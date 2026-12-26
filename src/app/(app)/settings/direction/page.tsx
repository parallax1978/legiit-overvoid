import { redirect } from "next/navigation";

/** The Direction page moved (D-103): "Tell Overvoid what to change" on the Strategy page does what it did. */
export default function Direction() {
  redirect("/strategy#tell");
}
