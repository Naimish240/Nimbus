"""Reference encoder/decoder for the Nimbus volume format. The spec is in FORMAT.md."""
from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import struct
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

import numpy as np

MAGIC = b'NVOL'
VERSION = 1
ALIGN = 8

# Default vertical levels: 0-15 km MSL every 500 m.
DEFAULT_LEVELS_M: List[float] = [float(z) for z in range(0, 15001, 500)]


@dataclass(frozen=True)
class FieldSpec:
    name: str
    dims: tuple
    units: str
    dtype: str           # 'float32' | 'uint8' | 'uint16'
    lo: float = 0.0      # physical range (before transform)
    hi: float = 0.0
    transform: str = 'linear'  # 'linear' | 'sqrt'
    long_name: str = ''
    required: bool = True


_2D, _3D = ('y', 'x'), ('z', 'y', 'x')

FIELDS: Dict[str, FieldSpec] = {s.name: s for s in [
    FieldSpec('lat', _2D, 'degrees_north', 'float32', long_name='latitude'),
    FieldSpec('lon', _2D, 'degrees_east', 'float32', long_name='longitude'),
    FieldSpec('terrain', _2D, 'm', 'uint16', -500, 9000, long_name='model terrain height above MSL'),
    FieldSpec('t2', _2D, 'degC', 'uint16', -90, 60, long_name='2 m temperature'),
    FieldSpec('rh2', _2D, '%', 'uint16', 0, 100, long_name='2 m relative humidity'),
    FieldSpec('u10', _2D, 'm/s', 'uint16', -100, 100, long_name='10 m eastward wind'),
    FieldSpec('v10', _2D, 'm/s', 'uint16', -100, 100, long_name='10 m northward wind'),
    FieldSpec('psfc', _2D, 'hPa', 'uint16', 300, 1100, long_name='surface pressure'),
    FieldSpec('precip_rate', _2D, 'mm/h', 'uint16', 0, 300, 'sqrt', long_name='precipitation rate'),
    FieldSpec('cloud_cover', _2D, '1', 'uint16', 0, 1, long_name='total cloud cover'),
    FieldSpec('temp', _3D, 'degC', 'uint8', -90, 50, long_name='air temperature'),
    FieldSpec('rh', _3D, '%', 'uint8', 0, 100, long_name='relative humidity'),
    FieldSpec('u', _3D, 'm/s', 'uint8', -100, 100, long_name='eastward wind'),
    FieldSpec('v', _3D, 'm/s', 'uint8', -100, 100, long_name='northward wind'),
    FieldSpec('w', _3D, 'm/s', 'uint8', -10, 10, long_name='upward wind'),
    FieldSpec('cloud_water', _3D, 'g/kg', 'uint8', 0, 10, 'sqrt', long_name='cloud liquid water mixing ratio'),
    FieldSpec('cloud_ice', _3D, 'g/kg', 'uint8', 0, 10, 'sqrt', long_name='cloud ice mixing ratio'),
    FieldSpec('rain', _3D, 'g/kg', 'uint8', 0, 10, 'sqrt', long_name='rain mixing ratio'),
    FieldSpec('snow', _3D, 'g/kg', 'uint8', 0, 10, 'sqrt', long_name='snow + graupel mixing ratio'),
    FieldSpec('cloud_fraction', _3D, '1', 'uint8', 0, 1, long_name='cloud fraction'),
    FieldSpec('refl', _3D, 'dBZ', 'uint8', -35, 75, long_name='radar reflectivity (10 cm)', required=False),
]}

REQUIRED_FIELDS = [n for n, s in FIELDS.items() if s.required]


def _encoding(spec: FieldSpec) -> Optional[dict]:
    if spec.dtype == 'float32':
        return None
    missing = int(np.iinfo(spec.dtype).max)
    if spec.transform == 'sqrt':
        lo, hi = np.sqrt(max(spec.lo, 0.0)), np.sqrt(spec.hi)
    else:
        lo, hi = spec.lo, spec.hi
    # Codes 0..missing-1 span [lo, hi].
    return dict(transform=spec.transform, offset=float(lo), scale=float((hi - lo) / (missing - 1)), missing=missing)


def quantize(values: np.ndarray, spec: FieldSpec) -> np.ndarray:
    values = np.asarray(values, dtype=np.float64)
    if spec.dtype == 'float32':
        return values.astype('<f4')
    e = _encoding(spec)
    nan = ~np.isfinite(values)
    v = np.where(nan, 0.0, values)
    if spec.transform == 'sqrt':
        v = np.sqrt(np.clip(v, 0.0, None))  # negative round-off -> 0
    q = np.rint((v - e['offset']) / e['scale'])
    q = np.clip(q, 0, e['missing'] - 1)
    q[nan] = e['missing']
    return q.astype('<u1' if spec.dtype == 'uint8' else '<u2')


def dequantize(raw: np.ndarray, encoding: Optional[dict]) -> np.ndarray:
    if encoding is None:
        return raw.astype(np.float32)
    out = encoding['offset'] + encoding['scale'] * raw.astype(np.float32)
    if encoding['transform'] == 'sqrt':
        out = out * out
    out[raw == encoding['missing']] = np.nan
    return out.astype(np.float32)


def _iso(t: dt.datetime) -> str:
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


@dataclass
class Volume:
    source: str
    init_time: dt.datetime
    valid_time: dt.datetime
    levels_m: List[float]
    projection: Dict[str, Any]
    fields: Dict[str, np.ndarray] = field(default_factory=dict)   # physical units, NaN = missing
    extra: Dict[str, Any] = field(default_factory=dict)           # e.g. run_id

    @property
    def shape2d(self) -> tuple:
        return self.fields['lat'].shape

    def bbox(self) -> List[float]:
        lat, lon = self.fields['lat'], self.fields['lon']
        return [round(float(np.nanmin(lon)), 4), round(float(np.nanmin(lat)), 4),
                round(float(np.nanmax(lon)), 4), round(float(np.nanmax(lat)), 4)]

    def validate(self) -> None:
        missing = [n for n in REQUIRED_FIELDS if n not in self.fields]
        if missing:
            raise ValueError(f'volume is missing required fields: {missing}')
        ny, nx = self.shape2d
        nz = len(self.levels_m)
        if list(self.levels_m) != sorted(self.levels_m):
            raise ValueError('levels_m must increase')
        for name, arr in self.fields.items():
            spec = FIELDS.get(name)
            if spec is None:
                raise ValueError(f'unknown field {name!r}')
            want = (nz, ny, nx) if spec.dims == _3D else (ny, nx)
            if arr.shape != want:
                raise ValueError(f'{name}: shape {arr.shape}, expected {want}')


def encode(vol: Volume, compresslevel: int = 6) -> bytes:
    vol.validate()
    blobs, metas, pos = [], [], 0
    for name, arr in vol.fields.items():
        spec = FIELDS[name]
        data = quantize(arr, spec).tobytes(order='C')
        pad = (-len(data)) % ALIGN
        meta = dict(name=name, long_name=spec.long_name, units=spec.units, dims=list(spec.dims),
                    dtype=spec.dtype, offset=pos, length=len(data))
        enc = _encoding(spec)
        if enc is not None:
            meta['encoding'] = enc
        metas.append(meta)
        blobs.append(data + b'\0' * pad)
        pos += len(data) + pad

    ny, nx = vol.shape2d
    header = dict(format='nimbus-volume', version=VERSION, source=vol.source,
                  init_time=_iso(vol.init_time), valid_time=_iso(vol.valid_time),
                  grid=dict(nx=nx, ny=ny, bbox=vol.bbox(), projection=vol.projection),
                  levels_m=[float(z) for z in vol.levels_m], level_reference='msl',
                  fields=metas, **vol.extra)
    hbytes = json.dumps(header, separators=(',', ':')).encode('utf-8')
    head = MAGIC + struct.pack('<I', len(hbytes)) + hbytes
    head += b'\0' * ((-len(head)) % ALIGN)
    return gzip.compress(head + b''.join(blobs), compresslevel=compresslevel, mtime=0)


def decode(buf: bytes) -> tuple[dict, Dict[str, np.ndarray]]:
    """Returns (header, {name: float32 array with NaN for missing})."""
    if buf[:2] == b'\x1f\x8b':
        buf = gzip.decompress(buf)
    if buf[:4] != MAGIC:
        raise ValueError('not a Nimbus volume (bad magic)')
    (hlen,) = struct.unpack('<I', buf[4:8])
    header = json.loads(buf[8:8 + hlen].decode('utf-8'))
    if header.get('version') != VERSION:
        raise ValueError(f"unsupported volume version {header.get('version')}")
    start = 8 + hlen
    start += (-start) % ALIGN
    nz, ny, nx = len(header['levels_m']), header['grid']['ny'], header['grid']['nx']
    out = {}
    for f in header['fields']:
        dtype = {'float32': '<f4', 'uint8': '<u1', 'uint16': '<u2'}[f['dtype']]
        shape = (nz, ny, nx) if f['dims'] == ['z', 'y', 'x'] else (ny, nx)
        raw = np.frombuffer(buf, dtype=dtype, count=int(np.prod(shape)), offset=start + f['offset']).reshape(shape)
        out[f['name']] = dequantize(raw, f.get('encoding'))
    return header, out


def write(vol: Volume, path: str) -> str:
    data = encode(vol)
    tmp = path + '.part'
    with open(tmp, 'wb') as fh:
        fh.write(data)
    os.replace(tmp, path)
    return path


def read(path: str) -> tuple[dict, Dict[str, np.ndarray]]:
    with open(path, 'rb') as fh:
        return decode(fh.read())
