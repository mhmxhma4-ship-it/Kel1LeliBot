import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MADARA XAUUSD",
  description: "Gold Trading Signals Dashboard",
  icons: {
    icon: [{ url: "/icon.jpg", type: "image/jpeg" }],
    apple: [{ url: "/icon.jpg", sizes: "128x128", type: "image/jpeg" }],
  },
  appleWebApp: {
    capable: true,
    title: "MADARA XAUUSD",
    statusBarStyle: "black-translucent",
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="apple-touch-icon" href="/icon.jpg" />
    </head>
      <body>{children}</body>
    </html>
  );
}
