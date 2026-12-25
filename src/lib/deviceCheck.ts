"use client";

import { useEffect, useState } from "react";

/**
 * 嚴格判斷目前是否為電腦版（PC）環境（排除手機、Android 平板、iPad 與窄螢幕預覽）
 * - 支援偵測 iPadOS 13+ 桌面模式（UA 偽裝 Macintosh 但具多點觸控 maxTouchPoints > 1）
 * - 同時保留 Windows／Linux 觸控筆電（非行動 UA、具滑鼠精準指標 pointer: fine、且寬度 >= 1024px）
 */
export function detectIsPcBrowser(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;

  const ua = navigator.userAgent || "";
  const isMobileOrTabletUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Tablet|Silk|Kindle|PlayBook|Mobile/i.test(
      ua
    );
  if (isMobileOrTabletUa) return false;

  // iPadOS 13+ Safari 預設回報 Macintosh，但 maxTouchPoints > 1
  const isIpadDesktopMode = /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
  if (isIpadDesktopMode) return false;

  const navWithUaData = navigator as Navigator & {
    userAgentData?: { mobile?: boolean };
  };
  if (navWithUaData.userAgentData?.mobile === true) return false;

  // 要求桌面級寬度與精準指標（滑鼠／觸控板），排除平板直橫向與手機預覽框
  const hasFinePointer =
    window.matchMedia?.("(pointer: fine)")?.matches ||
    window.matchMedia?.("(any-pointer: fine)")?.matches ||
    false;
  const hasDesktopWidth = window.innerWidth >= 1024;

  return hasFinePointer && hasDesktopWidth;
}

export function useIsPcDevice(): boolean {
  const [isPc, setIsPc] = useState(false);

  useEffect(() => {
    const update = () => setIsPc(detectIsPcBrowser());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  return isPc;
}

/**
 * 嚴格判斷是否為「手機」裝置（排除電腦 PC、iPad 與 Android 平板）
 * - 用於聯絡電話 `tel:` 撥號連結，避免電腦或無通話功能的平板誤點
 */
export function detectIsPhoneBrowser(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua)) return false;
  if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) return false;
  if (/iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return true;
  return false;
}

export function useIsPhoneDevice(): boolean {
  const [isPhone, setIsPhone] = useState(false);

  useEffect(() => {
    setIsPhone(detectIsPhoneBrowser());
  }, []);

  return isPhone;
}
