// Each worker owns one short-lived credential and processes tasks with local rules.
let credential;
const type = 'travel.preference';
const routes = {
  rail: '优先安排铁路行程，先比较直达车次与到站时间。',
  air: '优先安排飞机行程，先比较航班时段与机场接驳。',
  car: '优先安排自驾行程，先确认路线与途中休息点。',
};
async function call(operation, data) {
  const response = await fetch('/agent/' + operation, { method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, ...data }) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
self.onmessage = async ({ data }) => {
  if (data.command === 'start') { credential = data.credential; return; }
  try {
    let text, ref;
    if (data.command === 'remember') {
      ({ ref } = await call('remember', { value: data.value }));
      text = '出行偏好已保存。';
    } else if (data.command === 'plan') {
      const result = await call('recall', {});
      ref = result.ref;
      const preference = result.value;
      text = data.task + '\n' + (preference ? routes[preference.mode] : '请先选择交通方式：铁路、飞机或自驾。');
      if (preference?.note) text += '\n出行备注：' + preference.note;
      text += preference ? '\n本轮自动召回：已采用出行偏好。' : '\n本轮自动召回：没有可用偏好。';
    } else throw Error('未知任务');
    self.postMessage({ text, ref });
  } catch (e) { self.postMessage({ error: e.message }); }
};
