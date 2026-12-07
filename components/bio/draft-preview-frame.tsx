"use client";

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function DraftPreviewFrame({ children, mobile }: { children: ReactNode; mobile: boolean }) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  return <>
    <iframe title={mobile ? "Mobile draft website preview" : "Desktop draft website preview"}
      className="mx-auto block h-[72vh] max-w-full rounded-xl border bg-white"
      style={{ width: mobile ? 390 : "100%" }}
      srcDoc='<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>'
      onLoad={(event) => {
        const frame = event.currentTarget.contentDocument;
        if (!frame) return;
        frame.documentElement.className = document.documentElement.className;
    frame.body.className = document.body.className;
        for (const style of document.head.querySelectorAll('style,link[rel="stylesheet"]')) {
          frame.head.appendChild(style.cloneNode(true));
        }
        setBody(frame.body);
      }} />
    {body && createPortal(<div onClickCapture={(event) => {
      const link = (event.target as Element).closest("a");
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href");
      if (href?.startsWith("#")) body.ownerDocument.getElementById(href.slice(1))?.scrollIntoView();
    }}>{children}</div>, body)}
  </>;
}
