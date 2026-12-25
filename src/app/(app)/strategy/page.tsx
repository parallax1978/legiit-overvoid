import { Empty, PageHead } from "../../_ui/kit";

export const metadata = { title: "Strategy" };

/** The current marketing strategy and the campaigns prepared from it. */
export default async function Strategy() {
  return (
    <>
      <PageHead title="Strategy">What Overvoid is trying to do for Legiit, why, and the campaigns it has prepared.</PageHead>
      <Empty title="No strategy yet">Overvoid writes its first strategy once it has read enough evidence.</Empty>
    </>
  );
}
