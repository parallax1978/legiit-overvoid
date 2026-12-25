import { Empty, PageHead } from "../../_ui/kit";

export const metadata = { title: "Team tasks" };

/** Ready-to-use assignments for people, with what each one unlocks. */
export default async function Team() {
  return (
    <>
      <PageHead title="Team tasks">Work that needs a person, written so you can hand it straight to them.</PageHead>
      <Empty title="Nothing to hand out">When something needs a person, the assignment appears here.</Empty>
    </>
  );
}
