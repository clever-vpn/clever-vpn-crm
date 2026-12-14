## 改了什么 / 为什么

## 验证

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] 改了生成物来源时已重新生成（`db:embed` / `engine:sync` / `template:gen`）
- [ ] 文档与代码一致（README / docs 已同步）
- [ ] 没有提交密钥、`.dev.vars`、证书或私有地址

## 兼容性

- [ ] 没改对外接口（或只在 `/api/app/v1` 路径内新增字段）
- [ ] 迁移：无 / 新增（已跑 `npm run check:migrations`）
