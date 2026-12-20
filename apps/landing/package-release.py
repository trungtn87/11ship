import hashlib
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
ARCHIVE = ROOT.with_suffix(".zip")
PUBLIC_ASSETS = {
    "brand": {".png"},
    "fonts": {".woff2", ".txt"},
    "img": {".jpg", ".png", ".svg", ".webp"},
}
SITE_FILES = {"robots.txt", "sitemap.xml", "site.css", "site.js", "tokens.css"}


def package():
    subprocess.run(["node", "build.mjs", "--production"], cwd=ROOT, check=True)
    files = sorted(path for path in DIST.rglob("*") if path.is_file())
    for path in files:
        parts = path.relative_to(DIST).parts
        if any(part.startswith(".") for part in parts) or not (
            (len(parts) == 1 and path.name in SITE_FILES)
            or (len(parts) <= 2 and path.name == "index.html")
            or (len(parts) > 1 and path.suffix in PUBLIC_ASSETS.get(parts[0], set()))
        ):
            raise ValueError(f"Unexpected file in dist: {path}")

    with tempfile.TemporaryDirectory(prefix=".11Landing-package-", dir=ARCHIVE.parent) as stage:
        staging = Path(stage)
        candidate = staging / ARCHIVE.name
        with ZipFile(candidate, "w", compression=ZIP_DEFLATED) as archive:
            archive.write(DIST, "dist/")
            for path in files:
                archive.write(path, path.relative_to(ROOT).as_posix())

        unpacked = staging / "unpacked"
        expected = {path.relative_to(ROOT).as_posix(): path for path in files}
        with ZipFile(candidate) as archive:
            names = archive.namelist()
            if len(names) != len(expected) + 1 or set(names) != {"dist/"} | expected.keys():
                raise ValueError("Unexpected ZIP content or entry name")
            archive.extractall(unpacked)

        for name, original in expected.items():
            if (unpacked / name).read_bytes() != original.read_bytes():
                raise ValueError(f"ZIP extraction differs from build: {name}")
        subprocess.run(["node", "check-seo.mjs", str(unpacked / "dist")], cwd=ROOT, check=True)
        digest = hashlib.sha256(candidate.read_bytes()).hexdigest()
        candidate.replace(ARCHIVE)

    print(f"{ARCHIVE} | {ARCHIVE.stat().st_size:,} bytes | SHA-256 {digest}")


if __name__ == "__main__":
    package()
