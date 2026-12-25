#!/bin/sh
# Проверяет образ. Сначала убеждается, что Trivy узнал систему: иначе «ноль уязвимостей» ничего не значит.
set -eu
trivy() { node scripts/tool.mjs trivy image --config trivy.yaml "$@" online-booking:local; }
trivy --exit-code 0 --format json --list-all-pkgs >/tmp/trivy-image.json
node -e '
  const r = JSON.parse(require("fs").readFileSync("/tmp/trivy-image.json", "utf8"));
  const os = (r.Results ?? []).find((x) => x.Class === "os-pkgs");
  if (r.Metadata.OS?.Family !== "alpine" || !os?.Packages?.some((p) => p.Name === "musl")) {
    console.error("Trivy не распознал пакеты образа"); process.exit(1);
  }
  console.log(`Trivy видит Alpine ${r.Metadata.OS.Name}, пакетов: ${os.Packages.length}`);
'
trivy
