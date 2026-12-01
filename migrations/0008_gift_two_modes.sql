-- 礼包只有两类：无码（visible=1，上货架）/ 有码（visible=0，不上架，凭码兑换）。
-- 旧 UI 允许“上架 + 码”的意外组合；有码的一律收敛为有码礼包，码继续可用、货架入口消失。
UPDATE promotions
SET visible = 0
WHERE kind = 'gift'
  AND EXISTS (SELECT 1 FROM promotion_codes c WHERE c.promotion_id = promotions.id);

-- 旧版 visible=0 + 指定客户的礼包，实际一直出现在名单用户的货架上（货架查询原先带 OR）。
-- 无码的恢复为上架；有码的已在上一条变成有码模式，不再改动。
UPDATE promotions
SET visible = 1
WHERE kind = 'gift'
  AND visible = 0
  AND audience = 'specific'
  AND NOT EXISTS (SELECT 1 FROM promotion_codes c WHERE c.promotion_id = promotions.id);
