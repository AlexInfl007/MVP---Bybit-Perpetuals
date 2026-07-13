import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Axiom Flow — Liquidity Terminal", description: "Bybit perpetual liquidity analysis terminal" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="ru"><body>{children}</body></html>; }
