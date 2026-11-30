#!/usr/bin/env bash
set -euo pipefail
umask 022

destination=/opt/receiving-argos
commit=5d65831325b9a7971431e532d2e8c98e0c577090
source_sha256=30a5b3c019a299a5b1a5dc1e5cc47f054dc64ae28e6de8cc669c0d3043d26555

fail() { printf '%s\n' "$*" >&2; exit 1; }
free_space() { df -PB1 /opt | awk 'NR == 2 { print $4 }'; }

[[ "$EUID" -eq 0 ]] || fail 'Run the installer as root.'
[[ "$(uname -m)" == x86_64 ]] || fail 'This installer has been validated on x86-64 Linux.'
[[ ! -e "$destination" ]] || fail "Installation path already exists: $destination"
(( $(free_space) >= 3 * 1024 ** 3 )) || fail 'At least 3 GiB of free disk space is required to stage translation.'

staging=$(mktemp -d /opt/receiving-argos-stage.XXXXXX)
trap 'if [[ -d "$staging" ]]; then find "$staging" -depth -delete; fi' EXIT
chmod 0755 "$staging"
python3 -m venv --without-pip "$staging/venv"
download() {
    curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location \
        --retry 2 --connect-timeout 10 --max-time 180 -o "$2" "$1"
}
pip_install() {
    nice -n 10 pip3 --python "$staging/venv/bin/python" --disable-pip-version-check \
        install --no-cache-dir "$@"
}

download "https://codeload.github.com/argosopentech/argos-translate/tar.gz/$commit" "$staging/argos-source.tar.gz"
printf '%s  %s\n' "$source_sha256" "$staging/argos-source.tar.gz" | sha256sum --check
pip_install --only-binary=:all: 'setuptools==84.2.1' 'wheel==0.48.0' \
    'ctranslate2==4.9.1' 'sentencepiece==0.2.3' 'packaging==26.4' \
    'sacremoses==0.1.1' 'minisbd==0.9.5'
# The pinned revision optionally imports Stanza and spaCy. Single product names
# need no sentence splitter, so omit those large dependencies.
pip_install --no-deps --no-build-isolation "$staging/argos-source.tar.gz"
unlink "$staging/argos-source.tar.gz"

install -d "$staging/share/argos-translate/packages" "$staging/xdg-config/argos-translate" \
    "$staging/xdg-cache/argos-translate/downloads"
cat > "$staging/run-python" <<'WRAPPER'
#!/bin/bash
set -euo pipefail
path=${BASH_SOURCE[0]%/*}
export XDG_DATA_HOME="$path/share"
export XDG_CONFIG_HOME="$path/xdg-config"
export XDG_CACHE_HOME="$path/xdg-cache"
export ARGOS_PACKAGES_DIR="$XDG_DATA_HOME/argos-translate/packages"
export ARGOS_CHUNK_TYPE=NONE ARGOS_DEVICE_TYPE=cpu ARGOS_COMPUTE_TYPE=int8
export ARGOS_INTER_THREADS=1 ARGOS_INTRA_THREADS=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
exec "$path/venv/bin/python" -B "$@"
WRAPPER
chmod 0755 "$staging/run-python"
for model in translate-en_sk-1_9 translate-cs_en-1_9_6 translate-hu_en-1_9 translate-zh_en-1_9; do
    (( $(free_space) >= 2 * 1024 ** 3 + 300 * 1024 ** 2 )) || fail 'Disk reserve reached while staging models.'
    archive="$staging/$model.argosmodel"
    download "https://argos-net.com/v1/$model.argosmodel" "$archive"
    "$staging/run-python" -c 'from argostranslate import package; import sys; package.install_from_path(sys.argv[1])' "$archive"
    unlink "$archive"
done
(( $(free_space) >= 2 * 1024 ** 3 )) || fail 'Disk reserve would be too low.'
"$staging/run-python" - <<'PY'
from argostranslate import translate
for language, name in (("en", "whole milk"), ("cs", "čerstvé mléko"), ("hu", "friss tej"), ("zh", "新鲜牛奶")):
    result = translate.translate(name, language, "sk")
    if not result.strip() or result == name:
        raise RuntimeError(f"Translation model failed for {language}")
    print(f"{language} -> sk: {result}")
PY
mv -T -- "$staging" "$destination"
du -sh "$destination"
