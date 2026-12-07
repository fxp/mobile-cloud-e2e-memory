#!/usr/bin/env python3
"""Provision an authorized model credential over pinned SSH, without printing it."""
import argparse,json,re,shlex,subprocess
from pathlib import Path

cli=argparse.ArgumentParser()
cli.add_argument('--key-file',type=Path,required=True)
cli.add_argument('--host',required=True)
cli.add_argument('--ssh-config')
cli.add_argument('--model',default='glm-4-flash-250414')
args=cli.parse_args()
if not re.fullmatch(r'[a-zA-Z0-9_.-]{1,80}',args.model):cli.error('Invalid model ID')
raw=args.key_file.expanduser().read_text().strip()
assignment=re.fullmatch(r'(?:export\s+)?[A-Za-z_][A-Za-z_0-9]*=(.+)',raw)
key=(assignment.group(1) if assignment else raw).strip().strip('"').strip("'")
if len(key)<20 or any(c.isspace() for c in key):raise SystemExit('The credential file does not contain a usable key')
ssh=['ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes']
if args.ssh_config:ssh+=['-F',args.ssh_config]
script="""from pathlib import Path
import json,os,sys,subprocess
d=json.load(sys.stdin)
p=Path('/etc/memorykit-agents/model.key')
os.umask(0o077)
p.write_text(d['key']+'\\n');p.chmod(0o400)
folder=Path('/etc/systemd/system/memorykit-agent@.service.d')
folder.mkdir(parents=True,exist_ok=True)
(folder/'model.conf').write_text('[Service]\\nLoadCredential=model.key:/etc/memorykit-agents/model.key\\n')
(folder/'model-name.conf').write_text('[Service]\\nEnvironment=MEMORYKIT_TEXT_MODEL='+d['model']+'\\n')
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','restart','memorykit-agent@agent-a','memorykit-agent@agent-b'],check=True)
"""
subprocess.run([*ssh,args.host,'python3 -c '+shlex.quote(script)],input=json.dumps({'key':key,'model':args.model}).encode(),check=True)
print('Model credential installed and both Agents restarted.')
