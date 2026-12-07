// Demo configuration: no files, no password; links use the production address they'd have.
export const config = {
  port: 0,
  host: 'browser',
  dataDir: '',
  dbPath: ':memory:',
  secret: 'kokal-demo',
  noAuth: true,
  multiCompany: false,
  setupCode: '',
  platformAdmins: [],
  mailHost: '',
  serverIp: '',
  publicUrl: 'https://crm.kokallogistics.com',
  workers: true,
};
