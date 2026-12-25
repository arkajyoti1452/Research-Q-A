import { redirect } from "next/navigation";
import { requireUser } from "@/lib/supabase-server";
export default async function Home() {
  try { const { user } = await requireUser(); redirect(user ? "/dashboard" : "/login"); } catch { redirect("/login"); }
}
