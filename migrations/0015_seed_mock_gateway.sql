-- 开户预置曾把自测网关写成 active，但网关只认 draft / live / disabled，路由只取 live。
-- 只修复白名单非空的 mock 网关：它不产生真实扣款，且白名单仍会限制可见范围。
-- 白名单为空的异常记录保持原样，留给管理员补齐后再发布。
UPDATE `payment_gateways`
SET `status` = 'live'
WHERE `driver` = 'mock'
  AND `status` = 'active'
  AND `allowed_emails` IS NOT NULL
  AND json_valid(`allowed_emails`)
  AND json_array_length(`allowed_emails`) > 0;
