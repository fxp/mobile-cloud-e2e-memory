const id = location.hash.slice(1);
if (/^[0-9a-f]{32}$/.test(id)) {
  const launch = document.getElementById('launch');
  launch.href = 'intent://authorize/' + id + '#Intent;scheme=memorykit;package=com.fxp.memorykit;end';
  launch.hidden = false;
} else {
  document.getElementById('message').textContent = '申请链接无效，请助手重新发起。';
}
