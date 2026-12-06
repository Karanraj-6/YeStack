import type { Metadata } from "next";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "Recon · Northwind Assistant",
  description: "A conversational assistant grounded in Northwind policies through MCP.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full bg-[#0d0e12] font-sans text-neutral-100">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
