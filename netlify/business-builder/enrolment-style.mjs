export const enrolmentStyle = `
  @font-face {
    font-family: Lato; font-style: normal; font-weight: 400; font-display: swap;
    src: url('/fonts/business-builder/lato-400-latin.woff2') format('woff2');
  }
  @font-face {
    font-family: Lato; font-style: normal; font-weight: 700; font-display: swap;
    src: url('/fonts/business-builder/lato-700-latin.woff2') format('woff2');
  }
  @font-face {
    font-family: Montserrat; font-style: normal; font-weight: 600 800; font-display: swap;
    src: url('/fonts/business-builder/montserrat-600-800-latin.woff2') format('woff2');
  }
  :root {
    --oxford-blue: #1B263B; --legacy-gold: #C5A059; --burnt-ochre: #D48C2C;
    --cream: #FAF8F5; --warm-white: #FEFDFB; --ink-muted: #4A5568; --line: #D9D9DB;
    --heading: Montserrat, system-ui, sans-serif;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; flex-direction: column;
    background: var(--cream); color: var(--oxford-blue); font: 1rem/1.55 Lato, system-ui, sans-serif;
  }
  h1, h2, p, ol, ul, fieldset { margin: 0; }
  a { color: var(--oxford-blue); text-underline-offset: .2em; }
  :focus-visible { outline: 3px solid var(--oxford-blue); outline-offset: 4px; }
  .shell { width: min(100% - 2rem, 54rem); margin-inline: auto; }
  .skip-link { position: absolute; z-index: 1; inset: .5rem auto auto 1rem; padding: .6rem 1rem;
    background: var(--warm-white); transform: translateY(-150%); }
  .skip-link:focus { transform: none; }
  .masthead { background: var(--oxford-blue); border-bottom: 2px solid var(--legacy-gold); }
  .brand { min-height: 4.5rem; display: flex; align-items: center; gap: .75rem; color: white;
    font: 700 .96rem/1.2 var(--heading); text-transform: uppercase; letter-spacing: .04em; }
  .brand b { color: var(--legacy-gold); }
  .brand-mark { width: 2.5rem; height: 2.5rem; display: grid; place-items: center;
    color: var(--legacy-gold); border: 2px solid currentColor; border-radius: .5rem; }
  .brand-mark svg { width: 1.25rem; height: 1.25rem; }
  main { flex: 1; padding-block: clamp(1.5rem, 4vw, 3rem); }
  .heading { border-inline-start: 3px solid var(--burnt-ochre); padding-inline-start: 1rem; }
  .eyebrow { color: var(--ink-muted); margin-bottom: .35rem; font: 700 .78rem/1.3 var(--heading);
    letter-spacing: .075em; text-transform: uppercase; }
  h1 { font: 800 clamp(1.8rem, 5vw, 3rem)/1.12 var(--heading); letter-spacing: -.035em; }
  .steps { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: .5rem; margin-block: 1.5rem; }
  .steps li { border-bottom: 2px solid var(--line); padding: 0 0 .65rem; display: flex; align-items: center;
    gap: .5rem; color: var(--ink-muted); font: 600 .8rem/1.25 var(--heading); }
  .steps li[aria-current] { border-color: var(--burnt-ochre); color: var(--oxford-blue); font-weight: 800; }
  .step-marker { flex: 0 0 1.65rem; height: 1.65rem; display: grid; place-items: center; border-radius: 50%;
    border: 1px solid var(--line); background: var(--warm-white); }
  [aria-current] .step-marker { background: var(--oxford-blue); color: white; border-color: var(--oxford-blue); }
  .panel { padding: clamp(1rem, 4vw, 2rem); border: 1px solid var(--line); border-radius: .75rem;
    background: var(--warm-white); box-shadow: 0 .5rem 1.8rem #1b263b09; overflow-wrap: anywhere; }
  .panel > * + *, .form > * + * { margin-top: 1.15rem; }
  .intro, .hint { color: var(--ink-muted); }
  .intro { max-width: 58ch; }
  .form { min-width: 0; }
  fieldset { border: 0; padding: 0; min-width: 0; }
  legend, .field > span { font: 700 .95rem/1.4 var(--heading); }
  legend { padding: 0; margin-bottom: .75rem; }
  .options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .85rem; }
  .payment-card { min-width: 0; position: relative; cursor: pointer; display: grid;
    grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto auto 1fr;
    column-gap: .75rem; row-gap: .6rem; padding: 1rem; border: 1px solid #B5BAC3; border-radius: .6rem; }
  .payment-card:hover { border-color: var(--oxford-blue); }
  .payment-card:has(input:checked) { border-color: var(--oxford-blue); box-shadow: inset 0 0 0 1px var(--oxford-blue);
    background: #fbf6eb; }
  .payment-card:has(input:focus-visible) { outline: 3px solid var(--oxford-blue); outline-offset: 3px; }
  .payment-card input, .checkbox-field input { flex: none; width: 1.2rem; height: 1.2rem; margin: .05rem 0 0;
    accent-color: var(--oxford-blue); }
  .payment-card input { grid-column: 2; grid-row: 1; }
  .payment-label { grid-column: 1; grid-row: 1; font: 700 .88rem/1.35 var(--heading); }
  .payment-amount { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: baseline; gap: .4rem; }
  .amount { font: 800 clamp(1.7rem, 4vw, 2.25rem)/1.1 var(--heading); letter-spacing: -.035em; }
  .payment-terms { grid-column: 1 / -1; display: flex; flex-direction: column; gap: .25rem; margin-top: .25rem;
    padding-top: .65rem; border-top: 1px solid var(--line); color: var(--ink-muted); font-size: .9rem; }
  .payment-total { margin-top: auto; padding-top: .2rem; color: var(--oxford-blue); font-weight: 700; }
  .field { display: grid; gap: .4rem; }
  .field input { display: block; width: 100%; min-width: 0; min-height: 3rem; border: 1px solid #9EA6B3;
    border-radius: .35rem; background: var(--warm-white); color: var(--oxford-blue); padding: .6rem .8rem; font: inherit; }
  button { width: 100%; min-height: 3rem; border: 0; border-radius: .35rem; padding: .75rem 1rem; cursor: pointer;
    background: var(--legacy-gold); color: var(--oxford-blue); font: 700 .92rem/1.35 var(--heading); }
  button:hover { background: #D4B577; }
  .secondary { border: 1px solid #9EA6B3; background: transparent; }
  .secondary:hover { background: var(--cream); }
  .secure { display: flex; justify-content: center; align-items: center; gap: .45rem;
    margin-top: .65rem; color: var(--ink-muted); font-size: .86rem; text-align: center; }
  .secure svg { flex: 0 0 1rem; }
  .deadline { background: var(--cream); border-inline-start: 3px solid var(--burnt-ochre); padding: .6rem .85rem;
    border-radius: 0 .3rem .3rem 0; color: var(--ink-muted); font-size: .9rem; }
  .deadline strong { color: var(--oxford-blue); }
  .recovery { border-top: 1px solid var(--line); padding-top: .8rem; }
  .recovery summary { min-height: 2.75rem; display: list-item; width: fit-content; cursor: pointer;
    padding-block: .48rem; font-weight: 700; text-decoration: underline; text-underline-offset: .2em; }
  .recovery form { margin-top: .5rem; }
  .review-summary { background: var(--cream); padding: 1rem; border-radius: .5rem; }
  .review-summary h2 { font: 700 1rem/1.3 var(--heading); margin-bottom: .5rem; }
  .review-summary ul { margin-top: .5rem; padding-inline-start: 1.25rem; }
  .legal-link { display: inline-block; font-weight: 700; }
  .checkbox-field { display: flex; align-items: flex-start; gap: .65rem; cursor: pointer; padding: .9rem;
    border: 1px solid var(--line); border-radius: .4rem; }
  .footer { border-top: 1px solid var(--line); color: var(--ink-muted); background: var(--warm-white);
    font-size: .84rem; }
  .footer .shell { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: center;
    padding-block: 1rem; gap: .5rem 1rem; }
  .footer-links { display: flex; gap: 1rem; }
  @media (max-width: 36rem) {
    .steps { gap: .35rem; margin-block: 1.15rem; }
    .steps li { gap: .35rem; font-size: .69rem; }
    .step-marker { flex-basis: 1.38rem; height: 1.38rem; }
    .options { grid-template-columns: minmax(0, 1fr); }
    .payment-card { row-gap: .42rem; padding: .85rem; }
  }
`;
