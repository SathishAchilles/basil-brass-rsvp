import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Basil & Brass RSVP Agent",
  description: "Upload a guest list, let the agent chase RSVPs, and track the final headcount.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
