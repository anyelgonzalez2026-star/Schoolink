import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Schoolink — School All in One Link", template: "%s · Schoolink" },
  description: "One connected education platform for classrooms, learning, families, and school operations. Made By Anyel Gonzalez.",
  applicationName: "Schoolink",
  manifest: "/manifest.webmanifest",
  authors: [{ name: "Anyel Gonzalez" }],
  creator: "Anyel Gonzalez",
  keywords: ["school", "education", "classroom", "learning", "Schoolink"],
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0a1730",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem('schoolink-theme');if(t==='dark'){document.documentElement.dataset.theme='dark';}}catch(e){}`,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
