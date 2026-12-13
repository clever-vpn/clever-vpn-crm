/**
 * 应用页「使用指南」弹窗（居中 Modal）。
 *
 * 这份内容只干两件事：
 *  1. 说清"新建 App 为什么要 GitHub 账号、账号里放什么"（标题 + 开头一句）；
 *  2. 给出三步操作，中间嵌**真实安装页截图**，图上用红圈标出唯一要点的位置。
 *
 * 为什么不是抽屉：内容的重心是一张竖版截图，居中对话框能给它足够宽度，
 * 也不像侧边抽屉那样把阅读区压成窄条。
 *
 * 截图来源：用户提供的 GitHub 安装页截图（`assets/github-app-install.png`），
 * 账号名已替换成「你的账号」—— 租户界面不能出现别人的账号。GitHub 改版后
 * 重新截一张、按同样位置重画红圈即可，改文案只动 `app-guide.ts`。
 */
import type { CSSProperties, ReactNode } from "react";
import { Button, Collapse, Modal, Typography } from "antd";

import installShot from "../assets/github-app-install.png";
import {
  GITHUB_SIGNUP_URL,
  GUIDE_FAQ,
  GUIDE_LEAD,
  GUIDE_SIGNUP_LABEL,
  GUIDE_STEP1_TEXT,
  GUIDE_STEP1_TITLE,
  GUIDE_STEP2_TEXT,
  GUIDE_STEP2_TITLE,
  GUIDE_STEP3_TEXT,
  GUIDE_STEP3_TITLE,
  GUIDE_TITLE,
  INSTALL_CALLOUTS,
} from "./app-guide";

/** 与截图上红圈同色 */
const MARK = "#d1242f";

function StepTitle({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <Typography.Title level={5} style={{ margin: "0 0 4px", fontSize: 14, ...style }}>
      {children}
    </Typography.Title>
  );
}

export default function AppGuideModal({
  open,
  onClose,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  /** 走面板既有的「新建 App」（换票据 → 跳设计器），不是 GitHub 安装页直链 */
  onStart: () => void;
}) {
  return (
    <Modal
      title={GUIDE_TITLE}
      open={open}
      onCancel={onClose}
      centered
      width={680}
      style={{ maxWidth: "calc(100vw - 24px)" }}
      styles={{ body: { maxHeight: "80vh", overflowY: "auto", paddingRight: 6 } }}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12 }}>
          <Button type="text" onClick={onClose}>
            关闭
          </Button>
          <Button type="primary" onClick={onStart}>
            新建 App
          </Button>
        </div>
      }
    >
      <Typography.Paragraph style={{ marginBottom: 18 }}>{GUIDE_LEAD}</Typography.Paragraph>

      <StepTitle>{GUIDE_STEP1_TITLE}</StepTitle>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 20 }}>
        {GUIDE_STEP1_TEXT}{" "}
        <Typography.Link href={GITHUB_SIGNUP_URL} target="_blank" rel="noopener noreferrer">
          {GUIDE_SIGNUP_LABEL}
        </Typography.Link>
      </Typography.Paragraph>

      <StepTitle>{GUIDE_STEP2_TITLE}</StepTitle>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 10 }}>
        {GUIDE_STEP2_TEXT}
      </Typography.Paragraph>

      <img
        src={installShot}
        alt="GitHub 安装页截图：1 顶部确认账号，2 Repository access 保持 All repositories，3 点页面最下面的绿色 Install"
        style={{
          display: "block",
          width: "100%",
          maxWidth: 520,
          margin: "0 auto",
          borderRadius: 8,
          border: "1px solid #d0d7de",
        }}
      />

      <div style={{ height: 16 }} />

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {INSTALL_CALLOUTS.map((item) => (
          <div key={item.no} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <span
              style={{
                flex: "none",
                width: 20,
                height: 20,
                borderRadius: "50%",
                background: MARK,
                color: "#fff",
                fontSize: 12,
                fontWeight: 700,
                lineHeight: "20px",
                textAlign: "center",
              }}
            >
              {item.no}
            </span>
            <span>
              <Typography.Text strong>{item.where}</Typography.Text>
              <Typography.Text>：{item.text}</Typography.Text>
            </span>
          </div>
        ))}
      </div>

      <StepTitle style={{ marginTop: 20 }}>{GUIDE_STEP3_TITLE}</StepTitle>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 18 }}>
        {GUIDE_STEP3_TEXT}
      </Typography.Paragraph>

      <Collapse
        ghost
        style={{ background: "transparent" }}
        items={GUIDE_FAQ.map((faq, index) => ({
          key: String(index),
          label: faq.q,
          children: <Typography.Paragraph style={{ marginBottom: 0 }}>{faq.a}</Typography.Paragraph>,
        }))}
      />
    </Modal>
  );
}
