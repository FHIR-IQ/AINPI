import { describe, expect, it } from 'vitest';
import { readableName } from '@/lib/readable-name';

describe('readableName', () => {
  it.each([
    ['JANE DOE', 'Jane Doe'],
    ["JANE O'EXAMPLE", "Jane O'Example"],
    ['JANE DOE-ROE', 'Jane Doe-Roe'],
    ['JOHN Q MCEXAMPLE III', 'John Q McExample III'],
    ['ANNA DO', 'Anna Do'],
    ['JOHN ROE JR.', 'John Roe Jr.'],
    ['JOSÉ DOE', 'José Doe'],
  ])('person %s', (from, to) => expect(readableName(from, 'individual')).toBe(to));

  it.each([
    ['EXAMPLE CLINIC OF THE VALLEY, LLC', 'Example Clinic of the Valley, LLC'],
    ['THE EXAMPLE GROUP P.C.', 'The Example Group P.C.'],
    ["EXAMPLE CHILDREN'S CENTER INC", "Example Children's Center Inc"],
    ['ST EXAMPLE PT AND REHAB, LTD', 'St Example PT and Rehab, Ltd'],
    ['EXAMPLE CTR 3RD FLOOR', 'Example Ctr 3rd Floor'],
    ['QZX PHARMACY', 'QZX Pharmacy'],
    ['HCA EXAMPLE', 'HCA Example'],
    ['NYU EXAMPLE', 'NYU Example'],
    ['UCLA EXAMPLE', 'UCLA Example'],
    ['AT&T EXAMPLE', 'AT&T Example'],
    ['EXAMPLE A&E CLINIC', 'Example A&E Clinic'],
    ['EAR&EYE EXAMPLE&CO', 'Ear&Eye Example&Co'],
    ['THE EYE CARE AND SUN CENTER ONE', 'The Eye Care and Sun Center One'],
    ['ONE SUN EYE CARE', 'One Sun Eye Care'],
  ])('organization %s', (from, to) => expect(readableName(from, 'organization')).toBe(to));

  it.each([
    ['PITTSBURGH', 'Pittsburgh'],
    ['ST. LOUIS', 'St. Louis'],
    ['MCKEESPORT', 'McKeesport'],
    ['CITY OF INDUSTRY', 'City of Industry'],
    ['CERTIFIED REGISTERED NURSE ANESTHETIST (CRNA)', 'Certified Registered Nurse Anesthetist (CRNA)'],
    ['CLINICAL NURSE SPECIALIST (CNS)', 'Clinical Nurse Specialist (CNS)'],
    ['CARDIOVASCULAR DISEASE (CARDIOLOGY)', 'Cardiovascular Disease (Cardiology)'],
  ])('place %s', (from, to) => expect(readableName(from, 'place')).toBe(to));

  it('leaves a name that already has lower case as written', () => {
    expect(readableName('Jane deRoe', 'individual')).toBe('Jane deRoe');
    expect(readableName('eXample Health', 'organization')).toBe('eXample Health');
  });
});
