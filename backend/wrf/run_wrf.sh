#!/bin/bash
# Run WPS + WRF for one prepared run directory inside the ncar/iwrf image.
#
# The run directory must contain namelist.wps and namelist.input (see wrf/prepare_run.py).
# Everything is configurable through the environment so the orchestrator and the server can
# reuse this file unchanged:
#
#   RUN_DIR    run directory (rw)                       default /wrf_run
#   INPUT_DIR  staged GRIB files (ro)                   default /input
#   WPS_DIR    WPS install in the image                 default /home/wrfuser/WPS
#   WRF_DIR    WRF install in the image                 default /home/wrfuser/WRF
#   NPROCS     MPI ranks for real.exe and wrf.exe       default 4
#   VTABLE     ungrib Vtable name                       default Vtable.GFS
#   GRIB_GLOB  pattern of GRIB files in INPUT_DIR       default gfs.*
#   KEEP_INTERMEDIATE=1 keeps ungrib FILE:* output      default 0
#   TABLE_CACHE  dir (rw) holding Thompson MP lookup tables  default /wrf_cache if mounted
#               The first run computes them (~4 min, ~370 MB); later runs link the cached copies.
#   CLEANUP=0  keeps wrfinput/wrfbdy and per-run tables     default 1
#
# Progress is printed as "STAGE <name> <start|done> <seconds>" lines so a caller can parse them.

set -eo pipefail

# The image's environment (Intel MPI, netCDF, PATH) is only set up by /etc/bashrc.
# shellcheck disable=SC1091
source /etc/bashrc
set -u
# ungrib and metgrid keep whole fields on the stack too (not only wrf.exe): the default 8 MB is
# too small for large GRIB input, and ungrib then segfaults.
ulimit -s unlimited

RUN_DIR=${RUN_DIR:-/wrf_run}
INPUT_DIR=${INPUT_DIR:-/input}
WPS_DIR=${WPS_DIR:-/home/wrfuser/WPS}
WRF_DIR=${WRF_DIR:-/home/wrfuser/WRF}
NPROCS=${NPROCS:-4}
VTABLE=${VTABLE:-Vtable.GFS}
GRIB_GLOB=${GRIB_GLOB:-gfs.*}
KEEP_INTERMEDIATE=${KEEP_INTERMEDIATE:-0}
TABLE_CACHE=${TABLE_CACHE:-$([ -d /wrf_cache ] && echo /wrf_cache || true)}
CLEANUP=${CLEANUP:-1}
# Lookup tables Thompson microphysics (mp_physics=8) builds on first use. They depend only on the
# WRF build, so one copy serves every run.
THOMPSON_TABLES="qr_acr_qg_V4.dat qr_acr_qsV2.dat freezeH2O.dat"

die() { echo "ERROR: $*" >&2; exit 1; }

T0=$(date +%s)
stage_start() { STAGE_T=$(date +%s); echo "STAGE $1 start $((STAGE_T - T0))"; }
stage_done()  { echo "STAGE $1 done $(( $(date +%s) - T0 )) ($(( $(date +%s) - STAGE_T )) s)"; }

# expect_log <file> <pattern> <stage>: fail with the log tail when the success line is missing.
expect_log() {
    if ! grep -q "$2" "$1" 2>/dev/null; then
        echo "---- tail of $1 ----" >&2
        tail -n 40 "$1" >&2 || true
        die "$3 did not finish successfully (no '$2' in $1)"
    fi
}

[ -f "$RUN_DIR/namelist.wps" ]   || die "missing $RUN_DIR/namelist.wps"
[ -f "$RUN_DIR/namelist.input" ] || die "missing $RUN_DIR/namelist.input"
compgen -G "$INPUT_DIR/$GRIB_GLOB" > /dev/null || die "no GRIB files matching $INPUT_DIR/$GRIB_GLOB"

# ---------------------------------------------------------------- WPS
WPS_RUN="$RUN_DIR/wps"
mkdir -p "$WPS_RUN"
cd "$WPS_RUN"
rm -f GRIBFILE.* FILE:* met_em.* geo_em.* ./*.log
cp "$RUN_DIR/namelist.wps" namelist.wps
ln -sfn "$WPS_DIR/geogrid" geogrid      # GEOGRID.TBL
ln -sfn "$WPS_DIR/metgrid" metgrid      # METGRID.TBL
# A Vtable shipped with the run (e.g. Vtable.IFS_OPEN) wins over the image's own.
if [ -f "$RUN_DIR/$VTABLE" ]; then
    ln -sf "$RUN_DIR/$VTABLE" Vtable
else
    ln -sf "$WPS_DIR/ungrib/Variable_Tables/$VTABLE" Vtable
fi

stage_start geogrid
"$WPS_DIR/geogrid.exe" > geogrid.out 2>&1 || true
expect_log geogrid.out "Successful completion of geogrid" geogrid
stage_done geogrid

stage_start ungrib
"$WPS_DIR/link_grib.csh" "$INPUT_DIR"/$GRIB_GLOB
"$WPS_DIR/ungrib.exe" > ungrib.out 2>&1 || true
expect_log ungrib.out "Successful completion of ungrib" ungrib
# ungrib "succeeds" with empty output when it cannot decode the GRIB packing.
for f in FILE:*; do
    if [ ! -s "$f" ]; then
        echo "ungrib wrote an empty $f: the input GRIB could not be decoded" >&2
        tail -20 ungrib.out >&2
        exit 1
    fi
done
stage_done ungrib

stage_start metgrid
"$WPS_DIR/metgrid.exe" > metgrid.out 2>&1 || true
expect_log metgrid.out "Successful completion of metgrid" metgrid
stage_done metgrid

rm -f GRIBFILE.*
[ "$KEEP_INTERMEDIATE" = 1 ] || rm -f FILE:*

# ---------------------------------------------------------------- WRF
WRF_RUN="$RUN_DIR/wrf"
mkdir -p "$WRF_RUN"
cd "$WRF_RUN"
rm -f met_em.* rsl.* wrfinput_* wrfbdy_* wrfout_*
# Lookup tables and executables from WRF's run directory (everything except namelists).
for f in "$WRF_DIR"/run/*; do
    case "$(basename "$f")" in namelist.input*) continue ;; esac
    ln -sf "$f" .
done
ln -sf "$WRF_DIR/main/real.exe" real.exe
ln -sf "$WRF_DIR/main/wrf.exe" wrf.exe
ln -sf "$WPS_RUN"/met_em.d0* .   # every domain (d02 is the nest, when there is one)

# Values that only metgrid knows. A mismatch with the namelist makes real.exe abort.
MET_EM=$(ls met_em.d01.* | head -n 1)
HDR=$(ncdump -h "$MET_EM")
NUM_LEV=$(echo "$HDR" | sed -n 's/^\s*num_metgrid_levels = \([0-9]*\) ;.*/\1/p')
NUM_SOIL=$(echo "$HDR" | sed -n 's/^\s*:NUM_METGRID_SOIL_LEVELS = \([0-9]*\) ;.*/\1/p')
NUM_LU=$(echo "$HDR" | sed -n 's/^\s*:NUM_LAND_CAT = \([0-9]*\) ;.*/\1/p')
[ -n "$NUM_LEV" ] && [ -n "$NUM_SOIL" ] && [ -n "$NUM_LU" ] \
    || die "could not read level counts from $MET_EM (levels='$NUM_LEV' soil='$NUM_SOIL' landcat='$NUM_LU')"
echo "met_em: num_metgrid_levels=$NUM_LEV num_metgrid_soil_levels=$NUM_SOIL num_land_cat=$NUM_LU"
sed -e "s/@NUM_METGRID_LEVELS@/$NUM_LEV/" \
    -e "s/@NUM_METGRID_SOIL_LEVELS@/$NUM_SOIL/" \
    -e "s/@NUM_LAND_CAT@/$NUM_LU/" \
    "$RUN_DIR/namelist.input" > namelist.input

stage_start real
mpirun -np "$NPROCS" ./real.exe > real.out 2>&1 || true
expect_log rsl.out.0000 "SUCCESS COMPLETE REAL_EM" real.exe
mkdir -p logs_real && cp rsl.* logs_real/
stage_done real

if [ -n "$TABLE_CACHE" ]; then
    for t in $THOMPSON_TABLES; do
        [ -s "$TABLE_CACHE/$t" ] && ln -sf "$TABLE_CACHE/$t" .
    done
fi

stage_start wrf
ulimit -s unlimited
mpirun -np "$NPROCS" ./wrf.exe > wrf.out 2>&1 || true
expect_log rsl.out.0000 "SUCCESS COMPLETE WRF" wrf.exe
stage_done wrf

if [ -n "$TABLE_CACHE" ] && [ -w "$TABLE_CACHE" ]; then
    for t in $THOMPSON_TABLES; do
        if [ -f "$t" ] && [ ! -L "$t" ] && [ ! -s "$TABLE_CACHE/$t" ]; then
            cp "$t" "$TABLE_CACHE/$t.part" && mv "$TABLE_CACHE/$t.part" "$TABLE_CACHE/$t"
        fi
    done
fi

# ---------------------------------------------------------------- summary
mkdir -p "$RUN_DIR/output"
mv wrfout_d0* "$RUN_DIR/output/"
cp rsl.out.0000 rsl.error.0000 namelist.input "$RUN_DIR/output/"
if [ "$CLEANUP" = 1 ]; then
    # real.exe can regenerate these from met_em; the tables live in the cache (or are rebuilt).
    rm -f wrfinput_d0* wrfbdy_d01
    for t in $THOMPSON_TABLES; do [ -L "$t" ] || rm -f "$t"; done
fi
{
    echo "wall_seconds=$(( $(date +%s) - T0 ))"
    echo "nprocs=$NPROCS"
    echo "wrfout_files=$(ls "$RUN_DIR"/output/wrfout_d01_* | wc -l)"
    echo "wrfout_files_d02=$(ls "$RUN_DIR"/output/wrfout_d02_* 2>/dev/null | wc -l)"
    echo "wrfout_files_d03=$(ls "$RUN_DIR"/output/wrfout_d03_* 2>/dev/null | wc -l)"
    echo "run_dir_bytes=$(du -sb "$RUN_DIR" | cut -f1)"
} > "$RUN_DIR/output/summary.txt"
cat "$RUN_DIR/output/summary.txt"
echo "SUCCESS"
