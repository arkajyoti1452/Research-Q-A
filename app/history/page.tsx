import { Workspace } from "@/components/workspace";import { requireUser } from "@/lib/supabase-server";import { redirect } from "next/navigation";
export default async function History(){const {user}=await requireUser();if(!user)redirect("/login");return <Workspace page="history"/>;}
