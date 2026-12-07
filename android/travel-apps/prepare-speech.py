#!/usr/bin/env python3
"""Prepare the pinned Apache-2.0 Chinese offline model outside Git."""
import hashlib,json,shutil,tempfile,urllib.request,zipfile
from pathlib import Path
root=Path(__file__).resolve().parent
manifest=json.loads((root/'speech-model.json').read_text())
dest=root/'src/main/assets/model-cn'
if (dest/'uuid').is_file() and (dest/'uuid').read_text().strip()==manifest['sha256']:
    print('Chinese offline model already prepared')
    raise SystemExit(0)
with tempfile.TemporaryDirectory(prefix='memorykit-speech-') as tmp:
    archive=Path(tmp)/'model.zip'
    urllib.request.urlretrieve(manifest['url'],archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest()!=manifest['sha256']:
        raise RuntimeError('Speech model checksum mismatch')
    unpack=Path(tmp)/'unpacked';unpack.mkdir()
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            target=(unpack/entry.filename).resolve()
            if not target.is_relative_to(unpack.resolve()):
                raise RuntimeError('Unexpected archive path')
        z.extractall(unpack)
    source=unpack/manifest['directory']
    (source/'uuid').write_text(manifest['sha256']+'\n')
    dest.parent.mkdir(parents=True,exist_ok=True)
    if dest.exists():shutil.rmtree(dest)
    shutil.copytree(source,dest)
print('Chinese offline model prepared')
