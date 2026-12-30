import { readFileSync } from "node:fs";

export function readShopPortal() {
  return [
    readFileSync("apps/admin-portal/shop.html", "utf8"),
    readFileSync("apps/admin-portal/assets/shop.css", "utf8"),
    readFileSync("apps/admin-portal/assets/realtime-client.js", "utf8"),
    readFileSync("apps/admin-portal/assets/shop.js", "utf8"),
  ].join("\n");
}
