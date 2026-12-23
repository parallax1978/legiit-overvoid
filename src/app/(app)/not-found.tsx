import { More, PageHead } from "../_ui/kit";

/** An address that holds nothing for this person: never existed, has gone, or is not theirs to see. */
export default function NotFound() {
  return (
    <div className="page page-narrow">
      <PageHead title="Nothing here">This page does not exist, or your role does not include it.</PageHead>
      <p className="row">
        <More href="/">Go to the overview</More>
        <More href="/activity">See recent activity</More>
      </p>
    </div>
  );
}
