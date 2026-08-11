import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'miniManus',
  description: 'A tiny multi-agent workspace: orchestrator, researcher, PDF generator.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
