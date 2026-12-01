/**
 * 订单状态 → 展示文案与 Tag 颜色。
 *
 * 订单页与概览页必须显示同一套状态名；分两处写一定会漂（尤其是以后加状态时）。
 */
export interface OrderStatusView {
  /** antd Tag 的 `color` */
  color: string;
  text: string;
}

export const ORDER_STATUS: Record<string, OrderStatusView> = {
  pending: { color: "default", text: "待支付" },
  paid: { color: "blue", text: "已付款" },
  provisioning: { color: "orange", text: "发放中" },
  active: { color: "green", text: "已完成" },
  refunded: { color: "red", text: "已退款" },
  expired: { color: "default", text: "已超时" },
  closed: { color: "default", text: "已关闭" },
};

/** 未知状态原样显示（宁可露出内部值，也不要显示成"已完成"） */
export function orderStatusOf(status: string): OrderStatusView {
  return ORDER_STATUS[status] ?? { color: "default", text: status };
}
