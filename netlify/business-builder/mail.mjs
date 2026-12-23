import { day, pounds } from './config.mjs';

export function confirmationFor(row) {
  const offer = row.offer;
  const schedule = offer.dueDates.map(due => pounds(offer.later) + ' due on ' + day(due));
  const paymentDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'long' }).format(new Date(row.paid_at));
  return {
    to: row.email,
    subject: 'Your Business Builder enrolment and participant agreement',
    text: [
      'Hello ' + row.participant_name + ',',
      '',
      'Mind and Method Academy Ltd confirms your enrolment in ' + offer.programmeLabel + '.',
      'Enrolment reference: ' + row.enrolment_id,
      'Payment confirmed: ' + paymentDate + ' (UK date)',
      offer.startsOn ? 'Programme starts: ' + day(offer.startsOn) : 'Your programme start date is agreed individually.',
      ...(offer.rolling ? ['Six-month individual programme, including six weekly 60-minute one-to-one implementation sessions.'] : []),
      'Total programme fee: ' + pounds(offer.total) + ' GBP',
      'Initial payment received: ' + pounds(offer.today) + ' GBP',
      ...schedule,
      ...(!schedule.length ? ['Your programme fee is paid in full.'] : ['We will send your Stripe balance invoice separately. You make each instalment payment yourself.']),
      '',
      'Your accepted Participant Agreement version ' + row.agreement_version + ' is attached.',
      'To cancel, email info@mindandmethodacademy.com with a clear statement of your decision. The cancellation instructions and optional model form are in section 8 and Appendix A of the attached agreement.',
      ...(!offer.onboarding ? ['Mind and Method Academy will email your joining details separately.'] : []),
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
    // Test-mode mail goes only to the configured simulator or controlled inbox.
    const { data, error } = await resend.emails.send({
      ...message, from: settings.emailFrom, to: [settings.testSink ?? message.to],
    }, { idempotencyKey });
    if (error || !data?.id) throw new Error('Transactional email submission failed');
    return data.id;
  };
}
