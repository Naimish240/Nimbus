// Solar position. Same NOAA algorithm as backend/utils/pod.py (calc_solar_position), so the
// rainbow geometry agrees with the backend's scores and also works for sources the backend does
// not score (WRF runs).

export interface SunPosition {
  /** Degrees above the horizon (negative at night). */
  elevation: number;
  /** Degrees clockwise from north. */
  azimuth: number;
  /** Direction opposite the sun, degrees clockwise from north: where a rainbow is centred. */
  antisolarAzimuth: number;
}

const RAD = Math.PI / 180;

export function solarPosition(lat: number, lon: number, date: Date): SunPosition {
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1);
  const doy = Math.floor((date.getTime() - startOfYear) / 86_400_000) + 1;
  const hour = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;

  const gamma = ((2 * Math.PI) / 365) * (doy - 1 + (hour - 12) / 24);
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const tst = (((hour * 60 + eqtime + 4 * lon) % 1440) + 1440) % 1440;
  const ha = (tst / 4 - 180) * RAD;
  const latRad = lat * RAD;

  const cosZenith = Math.max(
    -1,
    Math.min(
      1,
      Math.sin(latRad) * Math.sin(decl) + Math.cos(latRad) * Math.cos(decl) * Math.cos(ha),
    ),
  );
  const zenith = Math.acos(cosZenith);
  const sinZenith = Math.sin(zenith);

  let azimuth = 180;
  if (Math.abs(sinZenith) > 1e-4) {
    const cosAz = Math.max(
      -1,
      Math.min(1, (Math.sin(decl) - Math.sin(latRad) * cosZenith) / (Math.cos(latRad) * sinZenith)),
    );
    azimuth = Math.acos(cosAz) / RAD;
    if (ha > 0) azimuth = 360 - azimuth;
  }
  return {
    elevation: 90 - zenith / RAD,
    azimuth,
    antisolarAzimuth: (azimuth + 180) % 360,
  };
}
