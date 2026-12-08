#!/usr/bin/env python3
"""Bootstrap service keys once. New users subsequently enroll without an administrator."""
import argparse, base64, json, shlex, subprocess
from pathlib import Path

cli = argparse.ArgumentParser()
cli.add_argument('--host', required=True)
cli.add_argument('--ssh-config')
cli.add_argument('--profile', type=Path, default=Path(__file__).resolve().parents[2]/'android/public-service.json')
cli.add_argument('--sms-file', type=Path)
cli.add_argument('--prepare-only', action='store_true')
args = cli.parse_args()
sms = json.loads(args.sms_file.read_text()) if args.sms_file else None
ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes']
if args.ssh_config:
    ssh += ['-F', args.ssh_config]
script = r'''
import base64, json, os, subprocess, sys, tempfile
from pathlib import Path
d=json.load(sys.stdin)
os.umask(0o077)
root=Path('/etc/memorykit');root.mkdir(mode=0o700,exist_ok=True)
identity=root/'identity.key'
if not identity.exists():
    with identity.open('xb') as f:f.write(os.urandom(32))
identity.chmod(0o400)
if identity.stat().st_size!=32:raise SystemExit('Existing identity key has an unexpected format')
public={}
for role in ('agent-a','agent-b'):
    folder=Path('/etc/memorykit-agents')/role;folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    key=folder/'enrollment.pem'
    if not key.exists():
        with tempfile.TemporaryDirectory(prefix='memorykit-enroll-',dir='/run') as tmp:
            generated=Path(tmp)/'key.pem'
            subprocess.run(['openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:3072','-out',str(generated)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            with key.open('xb') as f:f.write(generated.read_bytes())
    key.chmod(0o400)
    der=subprocess.check_output(['openssl','pkey','-in',str(key),'-pubout','-outform','DER'],stderr=subprocess.DEVNULL)
    public[role]=base64.b64encode(der).decode()
if not d['prepare']:
    vault=Path('/opt/memorykit/current')
    agent=Path('/opt/memorykit-agents/current')
    for file in [vault/'lib/self-service.js',vault/'lib/sms-provider.js',vault/'lib/tenant-vaults.js',agent/'deploy/mobilecloud/agents/enrollment.mjs']:
        if not file.is_file():raise SystemExit('Deploy the self-service source before enabling it')
    sms=root/'sms.json'
    if d['sms'] is not None:
        tmp=root/'sms.json.next'
        tmp.write_text(json.dumps(d['sms']));tmp.chmod(0o400);tmp.replace(sms)
    if not sms.is_file():raise SystemExit('A real SMS application credential/configuration is required')
    validate="require(process.argv[1]).smsSender(JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8')))"
    checked=subprocess.run(['/opt/memorykit/runtime/node-24.22.3','-e',validate,str(vault/'lib/sms-provider.js'),str(sms)],capture_output=True)
    if checked.returncode:raise SystemExit('SMS configuration validation failed; no services restarted')
    folder=Path('/etc/systemd/system/memorykit-vault.service.d');folder.mkdir(exist_ok=True)
    (folder/'self-service.conf').write_text('[Service]\nEnvironment=MEMORYKIT_SELF_SERVICE=1\nLoadCredential=identity.key:/etc/memorykit/identity.key\nEnvironment=MEMORYKIT_IDENTITY_KEY_FILE=/run/credentials/memorykit-vault.service/identity.key\nLoadCredential=sms.json:/etc/memorykit/sms.json\nEnvironment=MEMORYKIT_SMS_FILE=/run/credentials/memorykit-vault.service/sms.json\n')
    for role in ('agent-a','agent-b'):
        folder=Path('/etc/systemd/system/memorykit-agent@'+role+'.service.d');folder.mkdir(exist_ok=True)
        (folder/'enrollment.conf').write_text('[Service]\nLoadCredential=enrollment.pem:/etc/memorykit-agents/'+role+'/enrollment.pem\n')
    subprocess.run(['systemctl','daemon-reload'],check=True,stdout=subprocess.DEVNULL)
    units=['memorykit-vault','memorykit-agent@agent-a','memorykit-agent@agent-b']
    subprocess.run(['systemctl','restart',*units],check=True,stdout=subprocess.DEVNULL)
    for unit in units:
        subprocess.run(['systemctl','is-active','--quiet',unit],check=True)
    import time, urllib.request, urllib.error
    for port in (18789,18791,18792):
        ready=False
        for attempt in range(20):
            try:
                route='/health' if port==18789 else '/authorize'
                try:response=urllib.request.urlopen('http://127.0.0.1:'+str(port)+route,timeout=2)
                except urllib.error.HTTPError as error:response=error
                with response:
                    if port==18789:
                        ready=response.status==200 and json.load(response).get('authMode')=='phone-device'
                    else:ready=response.status==401 and response.headers.get('X-MemoryKit-Runtime')=='ecs-systemd'
                if ready:break
            except (OSError,ValueError):pass
            time.sleep(.5)
        if not ready:raise SystemExit('Service readiness verification failed')
print(json.dumps({'public':public,'enabled':not d['prepare']}))
'''
result = subprocess.run([*ssh,args.host,'python3 -c '+shlex.quote(script)],
                        input=json.dumps({'sms':sms,'prepare':args.prepare_only}).encode(),capture_output=True)
if result.returncode:
    # SSH/provider stderr can contain connection/account metadata. Keep it out of public logs.
    raise SystemExit('Service configuration failed. Check pinned SSH, deployed source and SMS application configuration.')
data = json.loads(result.stdout)
profile = json.loads(args.profile.read_text())
for role,key in data['public'].items():
    profile['agents'][role]['enrollmentKey'] = key
args.profile.write_text(json.dumps(profile,ensure_ascii=False,indent=2)+'\n')
print('Public enrollment pins updated. ' + ('Self-service enabled.' if data['enabled'] else 'Keys prepared; services unchanged.'))
