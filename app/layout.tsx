import type { Metadata } from "next";
import { Playfair_Display, Manrope, DM_Sans } from "next/font/google";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import "./globals.css";

function resolveMetadataBase(): URL | undefined {
  try {
    return new URL(publicSiteOrigin());
  } catch {
    return undefined;
  }
}

const playfair = Playfair_Display({
  subsets: ["latin"],
  variable: "--font-editorial",
  display: "swap",
});

const manrope = Manrope({
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});

const dmSans = DM_Sans({
  subsets: ["latin"],
  variable: "--font-body",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: "Biolio — Your whole world. One little link.",
  description:
    "Create a portfolio, publish your projects and journal, and receive inquiries through one shareable link.",

  openGraph: {
    title: "Biolio — Creator portfolios",
    description:
      "Build a portfolio for your work, videos, and writing.",
    siteName: "Biolio",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${playfair.variable} ${manrope.variable} ${dmSans.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col font-body bg-[#f4efe7] text-[#211b29]">
        {children}
      </body>
    </html>
  );
}
