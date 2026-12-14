"""Prepare a digest-verified, local JupyterLite distribution for the UI benchmark."""
import hashlib
import io
from pathlib import Path
import tarfile
from urllib.request import urlopen
import zipfile

base = Path(".cache")
base.mkdir(exist_ok=True)
target = base / "jupyterlite-ui"
wheel = base / "lite.whl"
url = ("https://files.pythonhosted.org/packages/45/88/67fed6c12effea8f3f05ecba4b98b480ec02728926ebe1422b7f63b6baf8/"
       "jupyterlite_core-0.8.8-py3-none-any.whl")
if not wheel.exists():
    with urlopen(url, timeout=90) as response:
        wheel.write_bytes(response.read())
data = wheel.read_bytes()
if hashlib.sha256(data).hexdigest() != "9dfea354dcada28b34142388ab6d7183bef816dfe2dc431b4b8174586e7f8434":
    raise ValueError("Unexpected JupyterLite wheel")
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    app = archive.read("jupyterlite_core/jupyterlite-app-0.8.8.tgz")
with tarfile.open(fileobj=io.BytesIO(app)) as archive:
    for member in archive:
        if not member.isfile():
            continue
        path = target / Path(member.name).relative_to("package")
        if not path.resolve().is_relative_to(target.resolve()):
            raise ValueError("Invalid archive path")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(archive.extractfile(member).read())
