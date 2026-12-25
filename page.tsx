import { isAuthed } from "@/lib/session";
import Login from "@/components/Login";
import App from "@/components/App";

export const dynamic = "force-dynamic";
export default async function Home() {
  return (await isAuthed()) ? <App /> : <Login />;
}
