/* 公开页的账号入口：根据现有登录态显示「登录」或「我的」。
 *
 * 这是站点自己的呈现逻辑，不是平台 SDK 的能力。文案、地址和样式都在页面里，
 * 这里只切换 data-account-view 对应的链接。初始两条都 hidden，避免登录态
 * 判断完成前点到错误去处；判断本身复用 SiteCrm.me()，不碰凭证。
 */
(function () {
  var links = document.querySelectorAll('[data-account-view]');
  if (!links.length) return;
  var site = window.SiteCrm;
  if (!site || typeof site.me !== 'function') return;

  function show(state) {
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      link.hidden = link.getAttribute('data-account-view') !== state;
    }
  }

  site.me().then(function (me) {
    show(me ? 'in' : 'out');
  }, function () {
    // 没有凭证时 me() 直接返回 null；会失败说明已有凭证但暂时无法验证。
    // 保留账号入口，别把服务故障表现成退出登录。
    show('in');
  });
})();
