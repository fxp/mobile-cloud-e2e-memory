#!/usr/bin/env python3
"""Run the native new-user flow against an explicitly isolated, synthetic local fixture."""
from pathlib import Path
from urllib.request import Request,urlopen
import argparse,hashlib,json,os,re,shlex,shutil,signal,subprocess,time

cli=argparse.ArgumentParser()
cli.add_argument('--fixture',type=Path,required=True)
cli.add_argument('--scrcpy',default=shutil.which('scrcpy'))
cli.add_argument('--serial')
cli.add_argument('--keep-apps',action='store_true')
args=cli.parse_args()
root=Path(__file__).resolve().parents[1]
folder=args.fixture.resolve()
config=json.loads((folder/'phone-fixture.json').read_text())
if config['control']!='http://127.0.0.1:19794':raise SystemExit('Loopback fixture required')
if not args.scrcpy or not Path(args.scrcpy).is_file():raise SystemExit('Supply a scrcpy executable that supports --new-display')
if not args.serial:
    devices=[line.split()[0] for line in subprocess.check_output(['adb','devices','-l'],text=True).splitlines() if 'model:P0110 ' in line and ' device ' in line]
    if len(devices)!=1:raise SystemExit('Select the authorized Android device with --serial')
    args.serial=devices[0]
adb=['adb','-s',args.serial]
def phone(*command):return subprocess.check_output(adb+list(command),text=True).strip()
def installed(package):
    result=subprocess.run(adb+['shell','pm','path',package],capture_output=True,text=True)
    return result.returncode==0 and bool(result.stdout.strip())
def control(path):
    q=Request(config['control']+'/__fixture/'+path,headers={'X-Fixture-Capability':config['capability']})
    with urlopen(q,timeout=10) as response:return json.load(response)
before=control('evidence')
if before['userCount']!=0:raise SystemExit('Restart the fixture with a fresh run before testing')
kit='com.fxp.memorykit.selftest.localtest'
packages={
    kit:root/'android/app/build-usb-test/outputs/apk/debug/app-debug.apk',
    kit+'.test':root/'android/app/build-usb-test/outputs/apk/androidTest/debug/app-debug-androidTest.apk',
    'com.fxp.memorykit.travel.journal.selftest.localtest':root/'android/travel-apps/build-usb-test/outputs/apk/writer/debug/travel-apps-writer-debug.apk',
    'com.fxp.memorykit.travel.weekend.selftest.localtest':root/'android/travel-apps/build-usb-test/outputs/apk/planner/debug/travel-apps-planner-debug.apk',
}
sdk=Path(os.environ.get('ANDROID_HOME',str(Path.home()/'Library/Android/sdk')))
aapt=next(iter(sorted((sdk/'build-tools').glob('*/aapt'),reverse=True)),None)
if not aapt:raise SystemExit('Android build tools required')
for package,apk in packages.items():
    manifest=subprocess.check_output([str(aapt),'dump','badging',str(apk)],text=True)
    if not re.search(r"package: name='"+re.escape(package)+r"'",manifest):raise SystemExit('Wrong APK application ID; no Apps installed')
ownership=folder/'owned-packages.json'
owned=json.loads(ownership.read_text()) if ownership.exists() else []
for package in packages:
    exists=installed(package)
    if exists and package not in owned:raise SystemExit('A test application already exists outside this run; refusing to replace it')
ownership.write_text(json.dumps(list(packages)))
out=folder/('phone-'+str(int(time.time())));out.mkdir(mode=0o700)
reverse=[];rec=None;display=None
try:
    for package in packages:
        if installed(package):subprocess.run(adb+['uninstall',package],check=True,stdout=subprocess.DEVNULL)
    for apk in packages.values():subprocess.run(adb+['install','-r',str(apk)],check=True,stdout=subprocess.DEVNULL)
    for package in packages:
        if package.endswith('.test'):continue
        assert subprocess.run(adb+['shell','run-as',package,'test','!','-e','files/provision.json'],capture_output=True).returncode==0
    for port in [19794,19795,19796]:
        if any(('tcp:'+str(port)) in line.split() for line in phone('reverse','--list').splitlines()):raise RuntimeError('A fixture port is already in use; no existing reverse mapping was changed')
        phone('reverse','tcp:'+str(port),'tcp:'+str(port));reverse.append(port)
    private_import='mkdir -p cache && umask 077 && cat >cache/phone-fixture.json'
    subprocess.run(adb+['shell','-T',shlex.join(['run-as',kit,'sh','-c',private_import])],input=(folder/'phone-fixture.json').read_bytes(),check=True,stdout=subprocess.DEVNULL)
    with (out/'record.log').open('w') as log:
        rec=subprocess.Popen([args.scrcpy,'-s',args.serial,'--new-display=900x1800/360','--no-vd-system-decorations','--no-audio','--no-playback','--time-limit=300','--record='+str(out/'local-fixture.mkv'),'--start-app=com.fxp.memorykit.travel.journal.selftest.localtest'],stdout=log,stderr=log)
        for _ in range(100):
            match=re.search(r'New display: .*?\(id=(\d+)\)',(out/'record.log').read_text())
            if match:display=match.group(1);break
            time.sleep(.1)
        else:raise RuntimeError('Recording display unavailable')
        (out/'phone-epoch').write_text(phone('shell','cat','/proc/uptime').split()[0])
        result=phone('shell','am','instrument','-w','-e','phase','self-service-fixture','-e','display',display,kit+'.test/com.fxp.memorykit.AccountSmoke')
        (out/'result.txt').write_text(result)
        timeline=phone('shell','run-as',kit,'cat','cache/onboarding.events');(out/'events.txt').write_text(timeline)
        evidence=control('evidence');(out/'evidence.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2))
        if 'PASS isolated fixture' not in result:
            diagnosis=subprocess.run(adb+['shell','run-as',kit,'cat','cache/onboarding-failure.txt'],capture_output=True,text=True)
            (out/'failure-ui.txt').write_text(diagnosis.stdout)
        assert 'PASS isolated fixture' in result,result
        assert evidence['userCount']==2 and evidence['users'][0]['memoryCount']==2 and evidence['users'][1]['memoryCount']==0
        assert all(row['allEncrypted'] for row in evidence['users'])
        assert evidence['devices'] and all(not row['active'] for row in evidence['devices'])
        (out/'apk-digests.json').write_text(json.dumps({package:hashlib.sha256(apk.read_bytes()).hexdigest() for package,apk in packages.items()},indent=2))
        print('PASS isolated native fixture: new users, automatic registration, memory sharing, tenant isolation and revoke')
        print('Evidence directory:',out)
finally:
    if rec and rec.poll() is None:
        rec.send_signal(signal.SIGINT)
        try:rec.wait(timeout=12)
        except subprocess.TimeoutExpired:rec.kill();rec.wait()
    for port in reverse:subprocess.run(adb+['reverse','--remove','tcp:'+str(port)],capture_output=True)
    if not args.keep_apps:
        for package in reversed(list(packages)):subprocess.run(adb+['uninstall',package],capture_output=True)
