# 安全策略

## 报告漏洞

**请不要在公开 issue 里报告安全漏洞。**

- 首选：GitHub 本仓库的 [Private vulnerability reporting](https://github.com/clever-vpn/clever-vpn-crm/security/advisories/new)
  （仓库页 → Security → Report a vulnerability）
- 或邮件：support@clever-vpn.org

请尽量写清：影响版本 / 部署形态（自托管、托管）/ 复现步骤 / 影响说明。我们会在确认后与报告者协调披露时间。

## 范围

- Worker 与后台 API：`src/`、`workers/`
- 认证、2FA、会话、权限与租户隔离
- 支付网关集成与密钥加密落库（`APP_SECRET` 派生）
- 站点发布与存储（R2 / KV）
- 自带站点模板 `site-template/`

以下不属于本仓库的范围：

- 平台侧服务与 API（cf-api）与设计控制面（site-studio / app-studio）——请通过
  [平台](https://www.clever-vpn.org) 的渠道报告；
- 第三方支付网关自身的问题。

## 支持版本

只对最新发布的 tag 与 `main` 提供安全修复；旧版本不单独回补。

## 响应

7 天内确认收到；确认有效后修复并发布，披露前会与报告者沟通。
