// 輕量 PWA Service Worker：僅啟用手機「安裝至桌面（真滿屏模式）」，絕不快取 /api/ 確保帳務資料 100% 即時
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // 全部直連網路，不攔截快取 API 或頁面避免看到過期庫存與排程
  if (event.request.method !== "GET") return;
});
