import { useEffect, useRef, useState } from "react";
import {
  Avatar,
  Breadcrumb,
  Button,
  Drawer,
  Dropdown,
  Layout,
  Menu,
  Tag,
  Typography,
  theme as antdTheme,
} from "antd";
import {
  AppstoreOutlined,
  CreditCardOutlined,
  DashboardOutlined,
  FileTextOutlined,
  GiftOutlined,
  LogoutOutlined,
  InboxOutlined,
  MenuOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TagsOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { api, type Me } from "../api";
import brandMarkUrl from "../assets/brand-mark-white.svg?url";
import {
  canNavigate,
  GATEWAY_LIST_PATH,
  navigate,
  parseGatewayRoute,
  parsePlanRoute,
  parsePromotionRoute,
  PLAN_LIST_PATH,
  promotionListPath,
} from "../nav";
import AccountSecurity from "./AccountSecurity";
import AuditLog from "./AuditLog";
import LoginDevices from "./LoginDevices";
import Domains from "./Domains";
import { PANEL_BASE, stripPanelBase } from "./panelBase";
import Customers from "./Customers";
import GatewayEditor from "./GatewayEditor";
import GatewaysList from "./GatewaysList";
import Marketing from "./Marketing";
import MarketingReport from "./MarketingReport";
import Orders from "./Orders";
import Overview from "./Overview";
import PlanEditor from "./PlanEditor";
import PlansList from "./PlansList";
import PromotionDetail from "./PromotionDetail";
import PromotionEditor from "./PromotionEditor";
import PromotionsList from "./PromotionsList";
import ReviewCodes from "./ReviewCodes";
import Settings from "./Settings";
import Site from "./Site";
import AppPage from "./App";
import Stores from "./Stores";

interface NavLeaf {
  key: string;
  href: string;
  label: string;
}

interface NavItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  /** 叶子节点才有 href；有 children 的就是分组 */
  href?: string;
  children?: NavLeaf[];
}

/**
 * 侧栏：一级只放"每天点"的四项（概览 / 客户 / 订单 / 套餐），其余按动静分组成
 * 营销 / 支付 / 工具 / 设置，子项直接可点（一次点到位）。
 *
 * **网站 / 应用 / 域名 为什么进「工具」二级**：它们初始化后偶发使用、不承载日常业务，
 * 占着一级位置会把高频项挤下去（2026-12-13 定，2026-12-14 改名）。
 * 不叫「产品」：VPN 业务里“产品”就是套餐，两个词会打架。这一组在 CRM 里只提供
 * **入口与开关**（真正的活在 studio / cf-api 里），所以叫工具名实相符。
 * 分组默认收起，当前页所在的分组会自动展开（见 `DEFAULT_OPEN_KEYS` 与 `Shell` 里的
 * effect）—— 低频道入口不该让侧栏溢出，也不该让选中项藏起来。
 *
 * 图标：套餐用价签（`TagsOutlined`），因为「工具」分组占了 2×2 方格 —— 它和原来的
 * 套餐图标看起来是一样的，零技术租户分不清。
 *
 * 路径**不带** `/admin` 前缀：面板入口就是 `/`（CRM 在自己的域名上，没必要多
 * 一层）。配了 `SITE_URL` 的自托管会挂在 `/admin` 下，由 `BASE` 统一拼接。
 */
const NAV: NavItem[] = [
  { key: "/", href: "/", label: "概览", icon: <DashboardOutlined /> },
  { key: "/customers", href: "/customers", label: "客户", icon: <TeamOutlined /> },
  { key: "/orders", href: "/orders", label: "订单", icon: <FileTextOutlined /> },
  { key: "/plans", href: "/plans", label: "套餐", icon: <TagsOutlined /> },
  {
    key: "/marketing",
    label: "营销",
    icon: <GiftOutlined />,
    children: [
      { key: "/marketing/overview", href: "/marketing/overview", label: "营销总览" },
      { key: "/marketing/coupons", href: "/marketing/coupons", label: "优惠券" },
      { key: "/marketing/gifts", href: "/marketing/gifts", label: "礼包" },
      { key: "/marketing/referrals", href: "/marketing/referrals", label: "邀请返利" },
      { key: "/marketing/report", href: "/marketing/report", label: "营销报表" },
    ],
  },
  {
    key: "/payments",
    label: "支付",
    icon: <CreditCardOutlined />,
    children: [
      { key: "/payments/gateways", href: "/payments/gateways", label: "支付网关" },
      { key: "/payments/stores", href: "/payments/stores", label: "商店渠道" },
    ],
  },
  {
    key: "/tools",
    label: "工具",
    icon: <AppstoreOutlined />,
    children: [
      { key: "/site", href: "/site", label: "网站" },
      { key: "/app", href: "/app", label: "应用" },
      { key: "/domains", href: "/domains", label: "域名" },
    ],
  },
  {
    key: "/settings-group",
    label: "设置",
    icon: <SettingOutlined />,
    children: [
      { key: "/settings", href: "/settings", label: "系统设置" },
      { key: "/settings/security", href: "/settings/security", label: "账号安全" },
      { key: "/settings/review-codes", href: "/settings/review-codes", label: "审核码管理" },
      { key: "/settings/audit", href: "/settings/audit", label: "审计日志" },
    ],
  },
];

/** 所有可点节点（分组本身不可点）——面包屑、选中态、手机 Tab 都靠它 */
const LEAVES: NavLeaf[] = NAV.flatMap((n) => (n.children ? n.children : [{ key: n.key, href: n.href!, label: n.label }]));

/** antd Menu / Drawer 共用同一份 items（含 SubMenu） */
const MENU_ITEMS = NAV.map((n) =>
  n.children
    ? {
        key: n.key,
        icon: n.icon,
        label: n.label,
        children: n.children.map((c) => ({ key: c.key, label: c.label })),
      }
    : { key: n.key, icon: n.icon, label: n.label },
);

/**
 * 默认展开「营销」「支付」：这两个是**每天会点**的二级入口，分类的意义是"一眼看全"。
 *
 * 「产品」「设置」默认收起（低频，且「设置」在头像菜单里已有直达入口）：四个分组
 * 全展开是 21 行，侧栏在 900px 高的屏幕上会切掉最后几项。直接打开 `/app`、`/site`
 * 这类深链接时，由 `Shell` 里的 effect 把所在分组展开 —— 选中项不能藏在收起的组里。
 */
const DEFAULT_OPEN_KEYS = ["/marketing", "/payments"];

/**
 * 旧地址 → 新地址。支付拆成二级菜单后，早期收藏的 `/gateways` 仍要能打开，
 * 否则"书签失效"会被当成功能坏了。`/admin/*` 这一层由 Worker 302 掉，不用管。
 */
const LEGACY_PATHS: Record<string, string> = {
  "/gateways": "/payments/gateways",
  "/stores": "/payments/stores",
};

/**
 * 手机底部标签栏只放"每天要点"的入口（Material / iOS 规范：3–5 个）。
 * 其余导航全部进左上角抽屉 —— 以后加功能不用再挤这里。
 */
const MOBILE_TABS = NAV.filter((n): n is NavItem & { href: string } => Boolean(n.href)).slice(0, 3);

/**
 * 面板的实际挂载前缀：默认空（入口就是 `/`）；自托管把官网放在根路径时，后台
 * 挂在 `/admin` 下，前缀由**首次加载的地址**决定，前端只需拼一次。
 */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 767.98px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767.98px)");
    const onChange = () => setMobile(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return mobile;
}

function usePathname(): [string] {
  const [path, setPath] = useState(stripPanelBase(window.location.pathname));
  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  useEffect(() => {
    // 浏览器后退：先过编辑器守卫；取消时把地址推回当前页
    const onPop = () => {
      const target = stripPanelBase(window.location.pathname);
      if (!canNavigate(target)) {
        window.history.pushState(null, "", PANEL_BASE + pathRef.current);
        return;
      }
      setPath(target);
    };
    // 应用内 navigate：守卫已在 navigate() 里过，这里只同步状态
    const onNav = () => setPath(stripPanelBase(window.location.pathname));
    window.addEventListener("popstate", onPop);
    window.addEventListener("crm:navigate", onNav);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("crm:navigate", onNav);
    };
  }, []);
  return [path];
}

export default function Shell({
  me,
  onLoggedOut,
  onMeChanged,
}: {
  me: Me;
  onLoggedOut: () => void;
  onMeChanged: (me: Me) => void;
}) {
  const [rawPath] = usePathname();
  const path = LEGACY_PATHS[rawPath] ?? rawPath;
  const [drawerOpen, setDrawerOpen] = useState(false);
  /**
   * 展开的分组是**受控**的：默认值之外要能跟着当前页走 —— 从书签 / studio 回面板
   * 直接落到 `/app`、`/site` 时，「产品」必须自动展开，否则选中项看不见。
   */
  const [openKeys, setOpenKeys] = useState<string[]>(DEFAULT_OPEN_KEYS);
  // 不用 antd Grid.useBreakpoint：它内部的 responsive observer 在长页面/滚动条
  // 变化时会重复 dispatch，React 报 Maximum update depth。这里只要一个布尔值。
  const isMobile = useIsMobile();
  const { token } = antdTheme.useToken();
  useEffect(() => {
    const group = NAV.find((item) =>
      item.children?.some((child) => path === child.href || path.startsWith(`${child.href}/`)),
    );
    if (!group) return;
    setOpenKeys((keys) => (keys.includes(group.key) ? keys : [...keys, group.key]));
  }, [path]);
  const gatewayRoute = parseGatewayRoute(path);
  const planRoute = parsePlanRoute(path);
  const promotionRoute = parsePromotionRoute(path);
  const current =
    LEAVES.find((item) => item.href === path) ??
    LEAVES.filter((item) => path.startsWith(item.href + "/")).sort(
      (a, b) => b.href.length - a.href.length,
    )[0] ??
    LEAVES[0]!;

  /** 列表页 → 编辑页的「返回」面包屑项 */
  const listCrumbLink = (label: string, href: string) => (
    <a
      href={PANEL_BASE + href}
      onClick={(e) => {
        e.preventDefault();
        navigate(href);
      }}
    >
      {label}
    </a>
  );

  const crumbs =
    gatewayRoute && gatewayRoute.kind !== "list"
      ? [
          { title: "控制台" },
          { title: listCrumbLink("支付网关", GATEWAY_LIST_PATH) },
          { title: gatewayRoute.kind === "new" ? "新增" : "编辑" },
        ]
      : planRoute && planRoute.kind !== "list"
        ? [
            { title: "控制台" },
            { title: listCrumbLink("套餐", PLAN_LIST_PATH) },
            { title: planRoute.kind === "new" ? "新增" : "编辑" },
          ]
        : promotionRoute && promotionRoute.mode !== "list"
          ? [
              { title: "控制台" },
              { title: listCrumbLink(current.label, promotionListPath(promotionRoute.kind)) },
              { title: promotionRoute.mode === "new" ? "新增" : promotionRoute.mode === "detail" ? "详情" : "编辑" },
            ]
          : path === "/settings/security/devices"
            ? [
                { title: "控制台" },
                { title: listCrumbLink("账号安全", "/settings/security") },
                { title: "登录设备" },
              ]
            : [{ title: "控制台" }, { title: current.label }];

  async function logout() {
    await api.logout().catch(() => undefined);
    onLoggedOut();
  }

  const page =
    path === "/" ? (
      <Overview />
    ) : path === "/settings" ? (
      <Settings me={me} />
    ) : path === "/settings/security" ? (
      <AccountSecurity me={me} onMeChanged={onMeChanged} />
    ) : path === "/settings/security/devices" ? (
      <LoginDevices />
    ) : path === "/settings/review-codes" ? (
      <ReviewCodes />
    ) : path === "/settings/audit" ? (
      <AuditLog />
    ) : path === "/customers" ? (
      <Customers />
    ) : path === "/orders" ? (
      <Orders />
    ) : planRoute?.kind === "list" ? (
      <PlansList />
    ) : planRoute?.kind === "new" ? (
      <PlanEditor mode="new" />
    ) : planRoute?.kind === "edit" ? (
      <PlanEditor mode="edit" id={planRoute.id} />
    ) : path === "/site" ? (
      <Site />
    ) : path === "/app" ? (
      <AppPage />
    ) : path === "/domains" ? (
      <Domains />
    ) : path === GATEWAY_LIST_PATH ? (
      <GatewaysList />
    ) : gatewayRoute?.kind === "new" ? (
      <GatewayEditor mode="new" />
    ) : gatewayRoute?.kind === "edit" ? (
      <GatewayEditor mode="edit" id={gatewayRoute.id} />
    ) : path === "/payments/stores" ? (
      <Stores />
    ) : path === "/marketing/overview" ? (
      <Marketing />
    ) : promotionRoute?.mode === "list" ? (
      <PromotionsList kind={promotionRoute.kind} />
    ) : promotionRoute?.mode === "new" ? (
      <PromotionEditor kind={promotionRoute.kind} mode="new" />
    ) : promotionRoute?.mode === "detail" ? (
      <PromotionDetail kind={promotionRoute.kind} id={promotionRoute.id} />
    ) : promotionRoute?.mode === "edit" ? (
      <PromotionEditor kind={promotionRoute.kind} mode="edit" id={promotionRoute.id} />
    ) : path === "/marketing/report" ? (
      <MarketingReport />
    ) : (
      <Placeholder title={current.label} hint="待实现" />
    );

  return (
    <>
      <Layout style={{ minHeight: "100vh" }}>
      {!isMobile && (
        <Layout.Sider
          width={208}
          theme="dark"
          style={{ position: "sticky", top: 0, height: "100vh", overflow: "hidden" }}
        >
          <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
            <Brand />
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
              <Menu
                theme="dark"
                mode="inline"
                selectedKeys={[current.key]}
                openKeys={openKeys}
                onOpenChange={setOpenKeys}
                items={MENU_ITEMS}
                onClick={({ key }) => navigate(key)}
                style={{ borderInlineEnd: "none" }}
              />
            </div>
            <div style={{ padding: "0 16px 16px", flexShrink: 0 }}>
              <Tag
                color={me.mail_ready ? "success" : "warning"}
                style={{ width: "100%", textAlign: "center", marginInlineEnd: 0 }}
              >
                {me.mail_ready ? "邮件通道已就绪" : "邮件通道未配置"}
              </Tag>
            </div>
          </div>
        </Layout.Sider>
      )}

      <Layout>
        <Layout.Header
          style={{
            position: "sticky",
            top: 0,
            zIndex: 20,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {isMobile ? (
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="打开菜单"
                onClick={() => setDrawerOpen(true)}
                style={{ marginInlineStart: -6 }}
              />
              <Typography.Text strong style={{ fontSize: 16 }}>
                {current.label}
              </Typography.Text>
            </div>
          ) : (
            <Breadcrumb items={crumbs} style={{ fontSize: 13 }} />
          )}

          <Dropdown
            placement="bottomRight"
            menu={{
              items: [
                {
                  key: "/settings/security",
                  icon: <SafetyCertificateOutlined />,
                  label: "账号安全",
                },
                { key: "/settings", icon: <SettingOutlined />, label: "系统设置" },
                { type: "divider" },
                { key: "logout", icon: <LogoutOutlined />, label: "退出登录", danger: true },
              ],
              onClick: ({ key }) =>
                key === "logout" ? void logout() : navigate(key),
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <Avatar
                size={30}
                style={{ background: token.colorPrimaryBg, color: token.colorPrimary }}
              >
                {me.email.slice(0, 1).toUpperCase()}
              </Avatar>
              {!isMobile && (
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  {me.email}
                </Typography.Text>
              )}
            </div>
          </Dropdown>
        </Layout.Header>

        <Layout.Content
          style={{
            // 手机底部有 Tab 栏，留出安全区
            padding: isMobile ? "16px 16px 88px" : 24,
            maxWidth: 1280,
            width: "100%",
            margin: "0 auto",
          }}
        >
          {page}
        </Layout.Content>
      </Layout>

      {/* 手机端导航：底部 Tab 栏（拇指可达，切换零成本） */}
      {isMobile && (
        <nav
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 30,
            display: "grid",
            // 高频入口 + 一个「更多」（打开抽屉）—— 以后加功能只进抽屉，不动这里
            gridTemplateColumns: `repeat(${MOBILE_TABS.length + 1}, 1fr)`,
            background: token.colorBgContainer,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            paddingBottom: "env(safe-area-inset-bottom)",
          }}
        >
          {MOBILE_TABS.map((item) => {
            const active = item.key === current.key;
            return (
              <button
                key={item.key}
                onClick={() => navigate(item.href)}
                style={{
                  border: 0,
                  background: "transparent",
                  padding: "8px 0 10px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 2,
                  fontSize: 11,
                  cursor: "pointer",
                  color: active ? token.colorPrimary : token.colorTextTertiary,
                }}
              >
                <span style={{ fontSize: 18, lineHeight: 1 }}>{item.icon}</span>
                {item.label}
              </button>
            );
          })}
          <button
            onClick={() => setDrawerOpen(true)}
            style={{
              border: 0,
              background: "transparent",
              padding: "8px 0 10px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 2,
              fontSize: 11,
              cursor: "pointer",
              // 当前页不在底部这四项里 ⇒ 高亮"更多"，告诉用户它在抽屉里
              color: MOBILE_TABS.some((t) => t.key === current.key)
                ? token.colorTextTertiary
                : token.colorPrimary,
            }}
          >
            <span style={{ fontSize: 18, lineHeight: 1 }}>
              <MenuOutlined />
            </span>
            更多
          </button>
        </nav>
      )}

      {/*
        手机端导航分两层（业界标准）：
          · 底部标签栏 = 每天要点的高频入口（MOBILE_TABS，3 个 + 「更多」）
          · 左上角汉堡 → 抽屉 = **全部**导航，以后加功能不用再挤底部
      */}
      <Drawer
        placement="left"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={260}
        title={<Brand />}
        styles={{
          // Brand 是深色侧栏用的白字/白标，抽屉标题栏也要跟着用深色底，否则看不见。
          // 色值与 `antd-theme.ts` 的 `Layout.siderBg` 一致。
          header: { padding: 0, borderBottom: "none", background: "#1b2337" },
          body: { padding: 0 },
        }}
      >
        <Menu
          mode="inline"
          selectedKeys={[current.key]}
          openKeys={openKeys}
          onOpenChange={setOpenKeys}
          items={MENU_ITEMS}
          onClick={({ key }) => {
            setDrawerOpen(false);
            navigate(key);
          }}
          style={{ borderInlineEnd: "none" }}
        />
        <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <Tag
            color={me.mail_ready ? "success" : "warning"}
            style={{ width: "100%", textAlign: "center", marginInlineEnd: 0 }}
          >
            {me.mail_ready ? "邮件通道已就绪" : "邮件通道未配置"}
          </Tag>
          <Button block icon={<LogoutOutlined />} danger onClick={() => void logout()}>
            退出登录
          </Button>
        </div>
      </Drawer>
      </Layout>
    </>
  );
}

function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "18px 20px 22px" }}>
      {/* 与 cf-dashboard 同一枚品牌标（深色底用白色变体）；装饰性，名称由右侧文字承担 */}
      <img src={brandMarkUrl} width={28} height={28} alt="" style={{ display: "block" }} />
      <span style={{ color: "#fff", fontWeight: 600, fontSize: 15, lineHeight: 1.2 }}>
        Clever VPN
        <span style={{ display: "block", fontSize: 11, fontWeight: 400, color: "#8b96ac" }}>
          运营控制台
        </span>
      </span>
    </div>
  );
}

function Placeholder({ title, hint }: { title: string; hint: string }) {
  const { token } = antdTheme.useToken();
  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: 24,
      }}
    >
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {title}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 24 }}>
        {hint}
      </Typography.Paragraph>
      <div style={{ textAlign: "center", color: token.colorTextQuaternary, padding: "32px 0" }}>
        <InboxOutlined style={{ fontSize: 28, display: "block", marginBottom: 8 }} />
        业务模块尚未实现
      </div>
    </div>
  );
}
