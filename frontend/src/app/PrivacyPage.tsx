import { contactEmail, operatorName, serviceProviders } from './operator';
import { supportUrl } from './support';

export default function PrivacyPage() {
  return <section className="page page-narrow about privacy">
    <header className="page-head"><div><h1>Privacy</h1><p>What SoloBoard stores, who can see it, and how to delete it.</p></div></header>
    <section className="about-part">
      <h2>Without an account</h2>
      <p>Your projects, tasks and notes are saved in this browser and are not sent to us. There are no ads, analytics or tracking cookies.</p>
    </section>
    <section className="about-part">
      <h2>With an account</h2>
      <dl className="about-readers">
        <div><dt>Your name and email address</dt><dd>To sign you in, and to show members of a shared project who you are</dd></div>
        <div><dt>Synced copy, if you turn on sync</dt><dd>Encrypted in your browser. We cannot read it, but see when it changed and how large it is</dd></div>
        <div><dt>Shared projects</dt><dd>Encrypted too. We can see the members, how many tasks are in each column, and when something changed</dd></div>
        <div><dt>Addresses you invite</dt><dd>Kept until the invite is used, or expires after 7 days</dd></div>
      </dl>
    </section>
    <section className="about-part">
      <h2>When you connect an agent</h2>
      <p>What the agent reads or changes passes through our server in readable form. We do not store it. The agent’s own provider also receives it, under its own privacy terms.</p>
    </section>
    <section className="about-part">
      <h2>Who else is involved</h2>
      <p>{serviceProviders ? `${serviceProviders} They handle` : 'Companies that carry traffic to this server, send its emails or sign you in can handle'} technical data such as your IP address.{supportUrl && ' The donation link opens another site, which has its own privacy terms.'}</p>
    </section>
    <section className="about-part">
      <h2>Deleting your data</h2>
      <p>Under Your data you can export your tasks, clear this browser, delete the synced copy or delete your account. Deleting the account removes your name, email address and online data. A random account number stays, so that old sign-ins are refused.</p>
    </section>
    <section className="about-part">
      <h2>Questions and requests</h2>
      <p>{operatorName && `SoloBoard is run by ${operatorName}. `}{contactEmail ? <>Write to <a href={`mailto:${contactEmail}`}>{contactEmail}</a></> : 'Contact whoever runs this server'} to ask about your data, or to have it corrected or deleted. You can also complain to your data protection authority.</p>
    </section>
  </section>;
}
