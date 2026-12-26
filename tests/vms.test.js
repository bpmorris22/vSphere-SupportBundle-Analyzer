'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadApp, plain } = require('./helpers/load-app');

/* ---- vCenter inventory rebuilt from logs ---- */
const named = (name, mo) => `2025-06-01T00:00:00Z info vpxd [vim.VirtualMachine:${mo},${name}]`;
const get = (file) => `2025-06-01T01:00:00Z info [user=bk] Got HTTP GET request for /folder/web/${file}?dcPath=DC&dsName=ds1 x`;

/* placed: MoRef -> host in the DRS dump (omit = no dump); baseline: MoRef -> name in the vSAN-health capture */
function vcenter({ lines = [], placed = null, baseline = {} }) {
  const a = loadApp(), c = a.c;
  c.MODE = 'toc'; c.BTYPE = 'vcsa';
  c.vpxdLines = () => lines;
  c.drmDumpSets = () => ({ latest: placed ? ['dump'] : [], earliest: [] });
  c.parseDrmPlacement = () => ({ date: '2025-06-01', place: placed || {}, spec: {} });
  c.vpxdHarvestNames = () => 0;
  c.vsanHealthBaseline = () => ({ vms: baseline, hosts: {}, dict: [], products: [], stamp: '', clusterUuid: '' });
  c.crackHashes = () => baseline;
  c.parseVcsaVms();
  a.vm = (n) => c.VMS.find((v) => v.name === n);
  a.names = () => plain(c.VMS.map((v) => v.name)).sort();
  return a;
}

test('a renamed VM is one row, with its files and former names', () => {
  const { c, names, vm } = vcenter({
    lines: [named('web-old', 'vm-10'), named('web', 'vm-10'), get('web-old.vmx'), get('web-old_1.vmdk'), get('web-old-000001.vmdk'), get('web-old_1-000002-ctk.vmdk'), get('web-old-flat.vmdk')],
    placed: { 'vm-10': 'host-1' }, baseline: { 'vm-10': 'web-older' },
  });
  assert.deepStrictEqual(names(), ['web']);
  const v = vm('web');
  assert.strictEqual(v.enc, '');
  assert.strictEqual(v.running, true);
  assert.strictEqual(v.disks.length, 4);
  assert.deepStrictEqual(plain(v.was).sort(), ['web-old', 'web-older']);
  c.VMEV = [{ vm: 'web-old', epoch: 1 }, { vm: 'other', epoch: 2 }];
  assert.strictEqual(c.vmEventsFor('web').length, 1);
});

test('a VM that came back under a new MoRef is still flagged', () => {
  const { vm } = vcenter({ lines: [named('db', 'vm-20')], placed: { 'vm-20': 'host-1' }, baseline: { 'vm-5': 'db' } });
  assert.match(vm('db').enc, /re-registered.*vm-5 -> vm-20/);
});

test('digits that belong to a VM name are not cut off as a disk number', () => {
  const { names } = vcenter({
    lines: [named('app-202401', 'vm-7'), named('srv_2019', 'vm-8'), named('constructor', 'vm-9'), get('app-202401_1.vmdk'), get('srv_2019.vmdk'), get('srv_2019_2-000003.vmdk')],
    placed: { 'vm-7': 'h' },
  });
  assert.deepStrictEqual(names(), ['app-202401', 'constructor', 'srv_2019']);
});

test('without a DRS dump the power state is unknown, not off', () => {
  const { c, $, vm } = vcenter({ lines: [named('a', 'vm-1')] });
  assert.match(vm('a').status, /unknown/);
  c.renderVcsaVms();
  assert.match($('vmsInfo').innerHTML, /no DRS dump/);
  assert.match(vcenter({ lines: [named('a', 'vm-1')], placed: { 'vm-3': 'h' } }).vm('a').status, /not powered on/);
});

test('a baseline VM is only "gone from the logs" when a vpxd log was read', () => {
  assert.match(vcenter({ lines: [named('a', 'vm-1')], baseline: { 'vm-2': 'gone' } }).vm('gone').enc, /not seen in current logs/);
  const v = vcenter({ baseline: { 'vm-2': 'gone' } }).vm('gone');
  assert.strictEqual(v.enc, '');
  assert.match(v.status, /unknown/);
});

/* ---- VM events ---- */
test('vCenter create and register tasks appear as VM events; other folder tasks do not', () => {
  const { c } = loadApp();
  const task = (what) => '2025-06-01T00:00:00.000Z info vpxd[1] [Originator@6876 sub=vpxLro opID=abc] [VpxLRO] -- BEGIN task-1 -- ' + what + ' -- 52ab(x)';
  c.BTYPE = 'vcsa';
  c.VPXD_LINES = ['group-v3 -- vim.Folder.createVm', 'group-v3 -- vim.Folder.registerVm', 'resgroup-8 -- vim.ResourcePool.createVm', 'vm-9 -- vim.VirtualMachine.powerOff',
    'group-v3 -- vim.ManagedEntity.destroy', 'group-v3 -- vim.ManagedEntity.rename'].map(task);
  c.parseVmEvents();
  assert.strictEqual(c.VMEV.length, 4);
  assert.strictEqual(c.VMEV.filter((e) => e.kind === 'create').length, 3);
  assert.ok(c.VMEV.some((e) => /new VM in group-v3/.test(e.vm)));
  assert.ok(c.ACT_METHOD.test('vim.Folder.createVm') && c.ACT_METHOD.test('vim.Folder.registerVm'));
});

test('ESXi create and register tasks appear as VM events', () => {
  const { c } = loadApp();
  const task = (op, t) => `2025-06-01T00:00:00.000Z In(166) Hostd[1]: [Originator@6876 sub=Vimsvc.TaskManager opID=${op} user=root] Task Created : ${t}`;
  c.BTYPE = 'esxi';
  c.parseVmwareLogs = () => {}; c.readMember = () => ''; c.resolveLog = (r) => r[0];
  c.logLinesRot = () => [
    task('esxui-1', 'haTask-ha-folder-vm-vim.Folder.createVm-111'),
    '2025-06-01T00:00:00.000Z In(166) Hostd[1]: [Originator@6876 sub="Vmsvc.vm:/vmfs/volumes/ds/web1/web1.vmx" opID=esxui-1 user=root] State',
    task('esxui-2', 'haTask-ha-folder-vm-vim.Folder.registerVm-112'),
    task('esxui-3', 'haTask-12-vim.VirtualMachine.powerOn-113'),
    task('x', 'haTask-ha-host-vim.host.ServiceSystem.start-1'),
  ];
  c.parseVmEvents();
  assert.deepStrictEqual(plain(c.VMEV.map((e) => e.vm)).sort(), ['(new VM)', 'objID 12', 'web1']);
});

/* ---- vmware.log timeline ---- */
const T = 1.75e12;
const powerOns = (start, n, sep) => Array.from({ length: n }, (_, i) => new Date(start + i * 60000).toISOString() + (sep || ' In(05) vmx ') + '- VigorTransportProcessClientPayload: opID=lro-' + i + ' seq=1: Receiving Bootstrap.PowerOn request').join('\n');

function timeline(texts) {
  const { c } = loadApp();
  c.MODE = 'tree';
  c.vmLogRels = () => Object.keys(texts);
  c.vmLogText = (r) => ({ txt: texts[r], capped: false, size: 1 });
  return c.parseVmLog('v/a.vmx');
}

test('VM timeline: the newest 600 events across all files are kept', () => {
  const r = timeline({ 'v/vmware.log': powerOns(T, 900), 'v/vmware-2.log': powerOns(T - 1e9, 300, '| vmx| I005: '), 'v/vmware-1.log': powerOns(T - 2e9, 50) });
  assert.strictEqual(r.events.length, 600);
  assert.strictEqual(r.events[599].opID, 'lro-899');
  assert.strictEqual(r.dropped, 650);
});
test('VM timeline: old and new log layouts are both read', () => {
  const r = timeline({ 'v/vmware.log': powerOns(T, 5), 'v/vmware-2.log': powerOns(T - 1e9, 5, '| vmx| I005: ') });
  assert.strictEqual(r.events.length, 10);
  assert.ok(!r.dropped);
});
test('VM timeline: repeated migration messages are merged within each file', () => {
  const mig = (start) => [0, 5, 60].map((s) => new Date(start + s * 1000).toISOString() + ' vmx VigorTransportProcessClientPayload: opID=l seq=1: Receiving Migrate.PrepareDestination request').join('\n');
  assert.strictEqual(timeline({ 'v/vmware.log': mig(T), 'v/vmware-1.log': mig(T - 1e9) }).events.length, 4);
});

test('VM timeline: all rotations come out of the archive in one pass, and the copy is removed', () => {
  const { c } = loadApp();
  let passes = 0, removed = ''; const read = [];
  c.MODE = 'toc'; c.TOCMAP = { 'v/a.log': 10, 'v/b.log': 10 };
  c.vmLogRels = () => ['v/a.log', 'v/b.log'];
  c.extractStripToTemp = () => { passes++; return 'c:\\tmp\\z'; };
  c.deleteTree = (p) => { removed = p; };
  c.vmLogText = (rel, ready) => { read.push(ready); return { txt: '' }; };
  c.parseVmLog('v/a.vmx');
  assert.strictEqual(passes, 1);
  assert.deepStrictEqual(read, ['c:\\tmp\\z\\v\\a.log', 'c:\\tmp\\z\\v\\b.log']);
  assert.strictEqual(removed, 'c:\\tmp\\z');
});

test('raw device mappings: spaces in names, and each LUN on the right disk', () => {
  const { c } = loadApp();
  const r = c.parseRdmCapture(['Disk a.vmdk is a Passthrough Raw Device Mapping', 'Maps to: vml.1', 'Disk my vm_1.vmdk is a Non-passthrough Raw Device Mapping', 'Maps to: vml.2',
    'Disk plain.vmdk is not an RDM', 'Maps to: vml.3'].join('\n'));
  assert.deepStrictEqual(plain(r.map((x) => [x.file, x.lun, x.phys])), [['a.vmdk', 'vml.1', true], ['my vm_1.vmdk', 'vml.2', false]]);
});
