import type { visit } from "../source/visit";

export const visit_zh: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "我们应该去哪里？",
  "public.booking.visit.line1": "街道地址",
  "public.booking.visit.line2": "公寓、套房或楼层（选填）",
  "public.booking.visit.city": "城市",
  "public.booking.visit.state": "省/州或地区（选填）",
  "public.booking.visit.postalCode": "邮政编码",
  "public.booking.visit.country": "国家/地区（选填）",
  "public.booking.visit.invalid": "请填写上门地址：街道地址，以及城市或邮政编码。",
};
