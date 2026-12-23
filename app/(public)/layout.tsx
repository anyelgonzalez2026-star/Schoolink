import { PublicHeader } from "@/components/PublicHeader";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="public-shell">
      <PublicHeader />
      <main id="main-content" className="public-main">{children}</main>
      <footer className="public-footer">Schoolink V1 · Made By Anyel Gonzalez · School directory listings come from public education registers and OpenStreetMap contributors.</footer>
    </div>
  );
}
