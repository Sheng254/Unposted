import { describe, expect, it } from 'vitest';
import { isFetchableHost, parseHomepage } from './homepage';
import { locationRank, shouldReplaceLocation } from './location';

describe('parseHomepage', () => {
  it('reads title, description and a schema.org address', () => {
    const html = `<html><head><title>Harbor &amp; Co</title>
      <meta property="og:description" content="Clinics for everyone.">
      <meta content="Harbor" property="og:site_name">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},
        {"@type":["Organization","MedicalOrganization"],"address":{"@type":"PostalAddress","addressLocality":"Melbourne","addressCountry":{"name":"Australia"}}}]}</script>
      </head></html>`;
    expect(parseHomepage(html)).toEqual({ title: 'Harbor & Co', description: 'Clinics for everyone.', siteName: 'Harbor', city: 'Melbourne', country: 'AU' });
  });

  it('states nothing it cannot read', () => {
    const facts = parseHomepage('<html><head><title>Hi</title><script type="application/ld+json">{not json</script></head></html>');
    expect(facts).toEqual({ title: 'Hi', description: '', siteName: '', city: '', country: '' });
    expect(parseHomepage('<script type="application/ld+json">{"@type":"Organization","address":"Somewhere"}</script>').country).toBe('');
  });

  it('refuses internal hosts', () => {
    expect(isFetchableHost('acme.com')).toBe(true);
    for (const h of ['localhost', '127.0.0.1', 'intranet.corp', 'foo', '[::1]', 'printer.local']) expect(isFetchableHost(h)).toBe(false);
  });
});

describe('location trust order', () => {
  it('ranks ats > sec > article > website > llm > unknown', () => {
    expect(['', 'llm', 'website', 'article', 'sec', 'ats'].map(locationRank)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(shouldReplaceLocation('article', 'sec')).toBe(true);
    expect(shouldReplaceLocation('sec', 'article')).toBe(false);
    expect(shouldReplaceLocation('website', 'website')).toBe(false);
  });
});
