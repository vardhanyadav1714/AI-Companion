import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

type RequestPeer = { ip: string; headers: Record<string, string | string[] | undefined> };

export function forwardedClientIp(request: RequestPeer, expectedKey: string): string {
  const supplied = request.headers["x-eva-proxy-key"];
  const address = request.headers["x-eva-client-ip"];
  if (!expectedKey || typeof supplied !== "string" || typeof address !== "string" || !isIP(address)) return request.ip;
  const left = Buffer.from(supplied);
  const right = Buffer.from(expectedKey);
  return left.length === right.length && timingSafeEqual(left, right) ? address : request.ip;
}
