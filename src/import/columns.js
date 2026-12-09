// Maps arbitrary spreadsheet headers (Apollo, LinkedIn Sales Nav, ZoomInfo, Hunter,
// hand-made sheets...) onto Kokal fields. Headers are normalised to lowercase
// alphanumerics before lookup, so "First Name", "first_name" and "FIRSTNAME" all match.

const ALIASES = {
  'contact.email': ['email', 'emailaddress', 'mail', 'email1', 'workemail', 'businessemail', 'primaryemail',
    'emailid', 'officialemail', 'officeemail', 'corporateemail', 'contactemail', 'professionalemail', 'emails'],
  'contact.first_name': ['firstname', 'first', 'fname', 'givenname', 'forename'],
  'contact.last_name': ['lastname', 'last', 'lname', 'surname', 'familyname'],
  'contact.full_name': ['name', 'fullname', 'contactname', 'personname', 'contact', 'person', 'prospect', 'leadname'],
  'contact.title': ['title', 'jobtitle', 'position', 'designation', 'role', 'jobrole', 'jobposition', 'occupation',
    'headline', 'currentposition', 'currenttitle'],
  'contact.department': ['department', 'departments', 'dept', 'function', 'jobfunction'],
  'contact.seniority': ['seniority', 'senioritylevel', 'level', 'managementlevel'],
  'contact.phone': ['phone', 'phonenumber', 'workphone', 'directphone', 'workdirectphone', 'officephone', 'telephone',
    'tel', 'contactnumber', 'contactno', 'phoneno', 'firstphone', 'businessphone', 'landline', 'contact_number'],
  'contact.mobile': ['mobile', 'mobilephone', 'cell', 'cellphone', 'mobilenumber', 'mobileno', 'whatsapp', 'personalphone'],
  'contact.linkedin': ['linkedin', 'linkedinurl', 'personlinkedinurl', 'linkedinprofile', 'linkedinprofileurl', 'profileurl', 'li'],
  'contact.twitter': ['twitter', 'twitterurl', 'twitterhandle', 'x'],
  'contact.city': ['city', 'personcity', 'contactcity', 'town', 'mailingcity'],
  'contact.state': ['state', 'region', 'province', 'personstate', 'contactstate', 'county', 'stateregion', 'stateprovince', 'mailingstate'],
  'contact.country': ['country', 'personcountry', 'contactcountry', 'countryregion', 'nation', 'mailingcountry'],
  'contact.location': ['location', 'personlocation', 'address', 'contactaddress', 'geo', 'contactlocation', 'personaddress', 'fulladdress'],
  'contact.notes': ['notes', 'note', 'comments', 'comment', 'remarks'],

  'company.name': ['company', 'companyname', 'organization', 'organisation', 'org', 'account', 'accountname',
    'employer', 'business', 'businessname', 'firm', 'companynameforemails', 'currentcompany'],
  'company.website': ['website', 'companywebsite', 'url', 'web', 'site', 'homepage', 'domain', 'companydomain',
    'websiteurl', 'companyurl'],
  'company.industry': ['industry', 'sector', 'vertical', 'companyindustry'],
  'company.size': ['employees', 'employeecount', 'numberofemployees', 'companysize', 'size', 'headcount',
    'noofemployees', 'staff', 'employeesize'],
  'company.linkedin': ['companylinkedin', 'companylinkedinurl', 'organizationlinkedin'],
  'company.phone': ['companyphone', 'corporatephone', 'hqphone', 'mainphone', 'switchboard'],
  'company.location': ['companyaddress', 'companylocation', 'hqlocation', 'headquarters', 'hq', 'companyfulladdress', 'accountaddress'],
  // Parts of a company's address in their own columns: put together into its location.
  'company.city': ['companycity', 'hqcity', 'accountcity', 'organizationcity'],
  'company.state': ['companystate', 'hqstate', 'companyregion', 'companyprovince', 'accountstate', 'organizationstate', 'companystateregion'],
  'company.country': ['companycountry', 'hqcountry', 'accountcountry', 'organizationcountry', 'companycountryregion'],
  'company.street': ['companystreet', 'companystreetaddress', 'companyaddress1', 'hqstreet', 'companyaddressline1'],
  'company.postcode': ['companypostalcode', 'companyzip', 'companyzipcode', 'companypostcode', 'hqzip', 'hqpostalcode'],
  'company.description': ['companydescription', 'seodescription', 'about', 'description', 'shortdescription'],
};

const LOOKUP = new Map();
for (const [field, list] of Object.entries(ALIASES)) for (const a of list) LOOKUP.set(a, field);

export const FIELDS = Object.keys(ALIASES);

export function normHeader(h) {
  return String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Given header names, return { header -> field } mapping. Headers that don't map to a
 * known field are mapped to `extra.<original header>` so no data is ever dropped.
 */
export function detectMapping(headers) {
  const mapping = {};
  const used = new Set();
  for (const h of headers) {
    if (h == null || String(h).trim() === '') continue;
    const n = normHeader(h);
    let field = LOOKUP.get(n);
    if (!field) {
      // fuzzy: "Contact Email Address", "E-mail (work)", "Company Name (legal)" ...
      if (/e?mail/.test(n) && !/status|verified|valid|opt|sent|bounce|domain|confidence|source/.test(n)) field = 'contact.email';
      else if (/linkedin/.test(n)) field = /company|org|account/.test(n) ? 'company.linkedin' : 'contact.linkedin';
      else if (/mobile|cell/.test(n)) field = 'contact.mobile';
      else if (/phone|tel/.test(n)) field = /company|corporate|hq|org/.test(n) ? 'company.phone' : 'contact.phone';
      else if (/^(company|organi[sz]ation|account)/.test(n) && /name$/.test(n)) field = 'company.name';
      else if (/title|designation|position/.test(n)) field = 'contact.title';
      else if (/website|domain/.test(n)) field = 'company.website';
    }
    // Only the first column claims a single-valued field; repeated ones (e.g. a 2nd email
    // column) go into extra and are still used for alternate emails.
    if (field && used.has(field)) field = null;
    if (field) used.add(field);
    mapping[h] = field || `extra.${String(h).trim()}`;
  }
  return mapping;
}
