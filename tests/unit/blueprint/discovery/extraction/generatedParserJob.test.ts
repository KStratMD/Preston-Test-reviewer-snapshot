import { runParserJob } from '../../../../../src/blueprint/discovery/extraction/workerJob';
import { parserFixtures } from './generatedParserFixtures';

const fixtures = parserFixtures();

describe('generated discovery parser jobs', () => {
  it.each(fixtures.filter(row => row[0] !== 'pdf'))('extracts generated %s without loading PDF.js', async (format, bytes, text) => {
    const loadPdfEngine = jest.fn(async () => { throw new Error('unexpected PDF engine load'); });
    const outcome = await runParserJob(format, bytes, { loadPdfEngine });
    expect(outcome.type).toBe('result');
    expect(JSON.stringify(outcome)).toContain(text);
    expect(loadPdfEngine).not.toHaveBeenCalled();
  });

  it('refuses an unavailable PDF engine without crediting empty extraction', async () => {
    const fixture = fixtures.find(([format]) => format === 'pdf');
    if (fixture === undefined) throw new Error('Generated PDF fixture is missing');
    await expect(runParserJob('pdf', fixture[1])).resolves.toEqual({
      type: 'failure',
      gap: { code: 'unsupported_format', detail: 'pdf_engine_unavailable' },
    });
  });
});
