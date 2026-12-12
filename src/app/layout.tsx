import type { Metadata } from 'next';
import { I18nProvider } from '@/components/I18nProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'AgentDebate — Lightweight Multi-Agent Discussion Platform',
  description:
    'WeChat-style multi-agent group debate with live web research, real-time opinion shift tracking, and structured outcome synthesis.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased selection:bg-emerald-200 selection:text-emerald-950">
        <I18nProvider>{children}</I18nProvider>
      </body>
    </html>
  );
}
