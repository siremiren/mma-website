import { day, pounds } from './config.mjs';

export function confirmationFor(row) {
  const offer = row.offer;
  const schedule = offer.dueDates.map(due => pounds(offer.later) + ' due on ' + day(due));
  return {
    to: row.email,
    subject: 'Your Business Builder enrolment and participant agreement',
    text: [
      'Hello ' + row.participant_name + ',',
      '',
      'Mind and Method Academy Ltd confirms your enrolment in ' + offer.programmeLabel + '.',
      'Enrolment reference: ' + row.enrolment_id,
      'Programme starts: ' + day(offer.startsOn),
      'Total programme fee: ' + pounds(offer.total) + ' GBP',
      'Initial payment received: ' + pounds(offer.today) + ' GBP',
      ...schedule,
      ...(!schedule.length ? ['Your programme fee is paid in full.'] : ['We will send your Stripe balance invoice separately. You make each instalment payment yourself.']),
      '',
      'Your accepted Participant Agreement version ' + row.agreement_version + ' is attached.',
      'Enquiries: info@mindandmethodacademy.com',
    ].join('\n'),
    attachments: [{
      filename: 'business-builder-participant-agreement-' + row.agreement_version + '.pdf',
      content: Buffer.from(row.pdf).toString('base64'),
    }],
  };
}

export function mailer(resend, settings) {
  return async (message, idempotencyKey) => {
    // Sandbox Mail always goes to Resend's simulator. Receipts contain only synthetic data in that environment.
    const { data, error } = await resend.emails.send({
      ...message, from: settings.emailFrom, to: [settings.testSink ?? message.to],
    }, { idempotencyKey });
    if (error || !data?.id) throw new Error('Transactional email submission failed');
    return data.id;
  };
}
