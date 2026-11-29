import { N_, t, type Key } from "@/i18n";
import type { ReachResult } from "@/lib/reach";
const STOP:Record<string,Key>={
  NEED_LOGIN:N_("平台需要登录，请在 Agent-Reach 中自行登录后重试。"),
  PLATFORM_BLOCKED:N_("平台要求验证，请先在官方页面完成。"),
  RATE_LIMITED:N_("平台限流，请稍后再试。"),
  NEED_SETUP:N_("渠道尚未配置，请按配置说明完成设置。"),
};
export function reachFailure(result:ReachResult):string {
  const key=STOP[result.error?.code??""];
  return key?t(key):result.error?.message||t("联网采集出错了");
}
