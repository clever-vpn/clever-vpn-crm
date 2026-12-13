/**
 * 「使用指南」的文案（纯数据，无 import）。
 *
 * 抽成独立模块的两个理由：
 *  1. 空状态提示与弹窗必须是**同一句话**，不能各写一份；
 *  2. 文案本身就是这里的"行为"，`test/web/app-guide.test.ts` 直接 import 它来做
 *     术语与链接的回归（面板文案改坏了，测试先红）。
 *
 * 三条硬约束（改文案前先读）：
 *  · **不给 GitHub 安装页直链**。安装回调要校验一次性 state cookie
 *    （`clever-vpn-app-studio` 的 `bind/index.ts` §callback），从 GitHub 直接装会撞
 *    「这次安装不是从刚才那一步发起的」。指南最后一步只能回面板走「新建 App」。
 *  · 图是真实截图（`assets/github-app-install.png`），上面的账号名已替换成「你的账号」：
 *    租户界面不能出现别人的账号。
 *  · 用结果词，不说实现词：不用 仓库 / 分支 / PR / OAuth / token / scope（见
 *    `clever-vpn-docs/docs/standards/ui-rules.md` §4）。
 */

export const GITHUB_SIGNUP_URL = "https://github.com/signup";

/**
 * 弹窗标题。原来叫"连接 App（一次就好）"——"连接 App"对租户是空话：
 * 他不知道自己已经有一个 App，也不知道要"连"什么。标题直接说背景与代价。
 */
export const GUIDE_TITLE = "新建 App 需要绑定 GitHub 账号";

export const GUIDE_LEAD =
  "你的 App 项目会存放在这个 GitHub 账号里。绑定一次就行，之后改 App 都在设计器里，不用再打开 GitHub。";

export const GUIDE_STEP1_TITLE = "1. 登录或注册 GitHub";
export const GUIDE_STEP1_TEXT =
  "有账号：直接登录。没有账号：免费注册，约 2 分钟，记得点开验证邮件。";
export const GUIDE_SIGNUP_LABEL = "打开 GitHub 注册页";

export const GUIDE_STEP2_TITLE = "2. 安装我们的工具";
export const GUIDE_STEP2_TEXT =
  "登录后 GitHub 会打开安装页（账号那行会显示你自己的），按图上三处点：";

export const GUIDE_STEP3_TITLE = "3. 回到设计器";
export const GUIDE_STEP3_TEXT =
  "装完会自动跳回，顶栏出现「账号 / 项目名」就可以开始改；没跳回来就回面板点「打开」。";

export interface InstallCallout {
  /** 图上红圈里的编号 */
  no: number;
  /** 这一处是什么（画在图上） */
  where: string;
  /** 要用户做什么 */
  text: string;
}

/** 安装页上只认这三处 —— 其余一律不动 */
export const INSTALL_CALLOUTS: InstallCallout[] = [
  { no: 1, where: "顶部账号", text: "确认是你自己的账号（或要用的组织）" },
  { no: 2, where: "Repository access", text: "不要动，保持默认的 All repositories" },
  { no: 3, where: "页面最下面的绿色按钮", text: "点 Install，别的都不用管" },
];

export interface GuideFaq {
  q: string;
  a: string;
}

export const GUIDE_FAQ: GuideFaq[] = [
  {
    q: "装到组织账号上，一直没跳回来？",
    a: "组织账号的按钮可能是 Install & Request，要等管理员批准；批准后回面板点「新建 App」会自动认出来。",
  },
  {
    q: "提示「这次安装不是从刚才那一步发起的」？",
    a: "安装要从面板点「新建 App」开始。已经在 GitHub 装过的，回面板再点一次会自动认出来。",
  },
];
