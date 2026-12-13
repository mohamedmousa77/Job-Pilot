import type { Dict } from './en';
import { xIt } from './x';

// Typed against the English dictionary: a missing or extra key fails the build.
export const it: Dict = {
  app: { name: 'JobPilot', tagline: 'Il tuo centro di comando personale per la ricerca di lavoro, con l’IA' },
  nav: { command: 'Centro di comando', applications: 'Candidature', emails: 'E-mail', discovery: 'Ricerca offerte', agents: 'Agenti', statistics: 'Statistiche', settings: 'Impostazioni', signOut: 'Esci' },
  common: {
    loading: 'Caricamento…', retry: 'Riprova', error: 'Si è verificato un errore', none: 'Nessuno', unknown: 'Sconosciuto', notAvailable: 'Non disponibile',
    phase: 'Fase', plannedIn: 'Prevista nella fase {n}', open: 'Apri', cancel: 'Annulla', confirm: 'Conferma', save: 'Salva', yes: 'Sì', no: 'No',
    updated: 'Aggiornato {time}', source: 'Fonte', search: 'Cerca', all: 'Tutti', from: 'Dal', to: 'Al', clear: 'Azzera filtri', results: '{n} risultati',
    language: 'Lingua', theme: 'Tema', light: 'Chiaro', dark: 'Scuro', system: 'Sistema', toggleTheme: 'Passa da tema chiaro a scuro',
    readOnly: 'Sola lettura nella fase 1', dateUnknown: 'data sconosciuta',
  },
  login: {
    title: 'Accedi a JobPilot', password: 'Password', trust: 'Considera attendibile questo dispositivo per 30 giorni', trustHint: 'Resti connesso fino a 12 ore di inattività invece di 30 minuti. Le azioni sensibili chiedono comunque la password.',
    submit: 'Accedi', wrong: 'Password errata.', limited: 'Troppi tentativi falliti. Riprova tra {n} minuti.',
    notConfigured: 'Nessuna password impostata.', notConfiguredHint: 'Apri un terminale in C:\\Users\\moham\\JobSearch ed esegui:', localOnly: 'JobPilot funziona solo su questo computer (127.0.0.1).',
  },
  confirm: { title: 'Conferma la password', text: 'Questa azione è sensibile. Inserisci la password per continuare.', wrong: 'Password errata.' },
  cc: {
    title: 'Centro di comando', subtitle: 'Oggi, {date}',
    metrics: { new_matching_jobs: 'Nuove offerte compatibili', applications_awaiting_approval: 'Candidature da approvare', emails_awaiting_approval: 'Email da approvare', submitted_applications: 'Candidature inviate', interviews_in_progress: 'Colloqui in corso', followups_due: 'Follow-up in scadenza', recent_replies: 'Risposte aziende (14 giorni)', attention: 'Da verificare' },
    attention: 'Da verificare', allClear: 'Niente da verificare.',
    today: 'Attività di oggi', todayCounts: { jobs_discovered: 'Offerte trovate', jobs_evaluated: 'Offerte valutate', documents_prepared: 'Documenti preparati', approvals: 'Approvazioni', submitted: 'Inviate', emails_sent: 'Email inviate', emails_received: 'Risposte ricevute' },
    noEvents: 'Ancora nessuna attività registrata oggi.',
    opportunities: 'Nuove opportunità compatibili', noOpportunities: 'Nessuna offerta verificata in attesa di decisione. La prossima ricerca è alle 09:00 e alle 16:00.',
    score: 'Pertinenza {n}', scoreHint: 'Punteggio interno di pertinenza calcolato dagli agenti dal tuo profilo. È una stima, non un dato oggettivo.',
    salary: { disclosed: 'Retribuzione indicata', not_disclosed: 'Retribuzione non indicata', negotiable: 'Negoziabile' }, contractUnknown: 'Contratto non indicato',
    agents: 'Attività degli agenti', agentsPlanned: 'Stato in tempo reale, attività correnti e log delle esecuzioni arrivano nella fase 2. Fino ad allora usa Herdr (hc ls) e logs\\runs.',
    unavailableTitle: 'Non ancora disponibile',
  },
  apps: {
    title: 'Candidature', subtitle: '{n} candidature dal tracker', searchPh: 'Azienda, posizione, id, note…',
    cols: { id: 'ID', company: 'Azienda', title: 'Posizione', status: 'Stato', column: 'Colonna bacheca', applied: 'Inviata', source: 'Fonte', score: 'Punteggio', next: 'Prossima azione', mode: 'Modalità', contract: 'Contratto' },
    filters: { status: 'Stato', column: 'Colonna bacheca', source: 'Fonte', mode: 'Modalità', minScore: 'Punteggio min.', dates: 'Inviata tra' },
    phaseNote: 'Tabella in sola lettura. Bacheca Kanban, dettagli, documenti e approvazioni arrivano nella fase 3.', empty: 'Nessuna candidatura corrisponde ai filtri.',
  },
  board: { new: 'Nuove', under_review: 'In valutazione', preparing: 'Preparazione documenti', awaiting_approval: 'In attesa della tua approvazione', approved: 'Approvate', submitted: 'Inviate', replied: 'Risposta azienda', interview: 'Colloquio', offer: 'Offerta ricevuta', rejected: 'Rifiutate', withdrawn: 'Ritirate', unmapped: 'Non mappato', hidden: 'Nascoste' },
  badge: { no_reply: 'nessuna risposta', acknowledged: 'ricevuta', screening: 'screening', assessment: 'test', accepted: 'accettata', by_employer: 'dall’azienda', by_you: 'da te', on_hold: 'sospesa', not_applied: 'non inviata', shortlisted: 'in shortlist', unverified: 'non verificata', expired: 'scaduta', legacy: 'storico' },
  planned: {
    discovery: { title: 'Ricerca offerte', text: 'Stato di ogni fonte di ricerca, punteggi spiegati voce per voce, filtri e annunci duplicati uniti.', phase: 4 },
    agents: { title: 'Agenti', text: 'Stato, attività corrente, prossima esecuzione e “Esegui ora” per l’Orchestrator e i cinque agenti, più le chat con ciascuno.', phase: 2 },
    statistics: { title: 'Statistiche', text: 'Candidature al mese, colloqui, offerte, tassi, rendimento per piattaforma e versione del CV, tempi di risposta e funnel, calcolati dal tracker.', phase: 3 },
    honest: 'Questa pagina non è ancora realizzata. Non mostra dati di esempio.',
  },
  settings: {
    title: 'Impostazioni',
    sections: { general: 'Generale', language: 'Lingua', appearance: 'Aspetto', schedule: 'Pianificazione ricerche', platforms: 'Piattaforme di ricerca', outlook: 'Integrazione Outlook', accounts: 'Account piattaforme', notifications: 'Notifiche', security: 'Sicurezza', backups: 'Backup e ripristino', preferences: 'Preferenze apprese', system: 'Informazioni agenti/sistema' },
    general: { text: 'JobPilot è l’interfaccia del tuo sistema JobSearch esistente. Il tracker Excel resta l’unica fonte di verità; agenti e attività pianificate funzionano anche senza JobPilot.', data: 'Cartella dati', tracker: 'Tracker' },
    language: { text: 'Lingua dell’interfaccia. Le candidature sono sempre scritte nella lingua di ciascun annuncio, indipendentemente da questa impostazione.' },
    appearance: { text: 'Tema' },
    schedule: { text: 'Le ricerche partono ogni giorno alle 09:00 e alle 16:00 (Europe/Rome). Una ricerca saltata a PC spento viene eseguita una sola volta al riavvio. Follow-up: lun–ven 09:30. Report settimanale: venerdì 17:30. Backup: ogni giorno alle 22:00.', note: 'Sola lettura. Gli orari della prossima esecuzione in tempo reale arrivano nella fase 2.' },
    platforms: { text: 'LinkedIn, Indeed, iProgrammatori, InfoJobs, Glassdoor, pagine carriere aziendali, altri portali italiani.' },
    outlook: { text: 'Outlook classico locale (il tuo account Gmail), solo le cartelle "Job Search".' },
    accounts: { text: 'I tuoi accessi alle piattaforme (usati solo nella finestra del browser di JobPilot).' },
    notifications: { text: 'Notifiche nell’app e notifiche di Windows.' },
    preferences: { text: 'Ciò che gli agenti imparano dalle tue decisioni, come proposte che puoi rivedere, modificare o eliminare. Non modificano mai automaticamente il profilo o preferences.json.' },
    security: {
      session: 'Questa sessione', trusted: 'Dispositivo attendibile', notTrusted: 'Solo questa sessione del browser', idle: 'Disconnessione dopo {n} minuti di inattività',
      devices: 'Dispositivi attendibili', noDevices: 'Nessun dispositivo attendibile.', current: 'questo dispositivo', revoke: 'Revoca', revoked: 'revocato', lastUsed: 'ultimo uso {d}', expires: 'scade {d}',
      signOutAll: 'Esci da tutti i dispositivi', changePassword: 'Cambia password', newPassword: 'Nuova password (min. 10 caratteri)', repeat: 'Ripeti la nuova password', mismatch: 'Le password non coincidono.', changed: 'Password cambiata. Accedi di nuovo.',
      audit: 'Registro di sicurezza',
    },
    backups: {
      text: 'I backup non vengono mai eliminati automaticamente. Una copia del tracker viene creata ogni giorno, prima di ogni approvazione, rifiuto, modifica, invio e candidatura, e ogni notte (verificata con SHA-256).',
      disk: 'Spazio su disco: {free} GB liberi su {total} GB', lowDisk: 'Spazio su disco insufficiente', file: 'File', reason: 'Motivo', size: 'Dimensione', created: 'Creato', restoreNote: 'Il ripristino da JobPilot arriva nella fase 7. Fino ad allora: node tools\\tracker.mjs backups / verify-backups.',
    },
    system: { validation: 'Verifica del tracker', validationText: 'Controlla che JobPilot mostri ogni record del tracker con id, stati e campi principali invariati.', passed: 'Tutti i controlli superati', failed: 'Alcuni controlli non superati', counts: 'Record per foglio', agents: 'Agenti (invariati)', bind: 'In ascolto su', node: 'Node.js' },
  },
  x: xIt,
};
