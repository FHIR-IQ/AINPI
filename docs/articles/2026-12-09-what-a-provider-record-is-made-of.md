# What a provider record is made of

*by Eugene Vestel · 2026-12-09 · for anyone who builds on provider data*

A provider directory row looks like one fact: this doctor, at this practice,
at this address. It is really five facts joined together, and each one is
known first by a different source. No single file holds all five correctly.
Data: CMS National Provider Directory, release 2026-10-07.

*Updated 2026-12-22: four paragraphs added, using CMS's 2026-11-03,
2026-12-02 and 2026-12-10 exports and AINPI's provider pages. The other
figures are still from release 2026-10-07.*

---

## In plain words

Think about what you need to send a referral to Dr. Smith.

You need to know she is a real, licensed clinician who is not barred from
federal programs. You need to know she works at Valley Cardiology, which
practice address she sees patients at, and where Valley Cardiology's records
system accepts requests.

Each of those is a separate fact. The federal provider registry knows who
she is. Her state board knows her license. Two federal lists know whether she
is excluded. Valley Cardiology and the health plans that pay it know she
works there. The practice's software vendor knows its web address for
records. The national directory collects many of these, but it does not
author them. Where it has a gap, another public source sometimes fills it.

A model of what these things are and how they connect is what data people
call an ontology. It sounds abstract. In practice it is a list of the things
that exist, the links between them, and for each link, who is in a position
to know it.

## The five parts

![One provider record is five linked facts with different owners](https://ainpi.dev/articles/what-a-provider-record-is-made-of/fig1-record-and-owners.png)

**The clinician.** A person with one National Provider Identifier (NPI). The
national directory is strongest here: 7,481,907 practitioner records, one
per NPI. Identity comes from the federal registry (NPPES). Licensure comes
from state boards. Exclusion status comes from two federal lists, OIG's and
SAM.gov's, which overlap but are not the same.

**The role.** Which organization the clinician works for, and as what. This
is the link most uses depend on, and it is the weakest one in the national
directory. Of 227,917 active practitioners in Pennsylvania, 100,379 (44.0%)
have any role at all. For the rest, the directory names no organization.
Counting CMS enrollment and other sources, 100,974 (44.3%) have an
affiliation somewhere.
The gap is not random: 77.2% of Pennsylvania advanced practice providers have
a role, against 6.2% of nurses. Coverage follows Medicare billing, not
clinical practice.

A raw count of roles can mislead too. CMS's 2026-12-10 export holds
23,678,156 role records, against 11,192,937 in the 2026-11-03 export. Roles
that name an organization barely moved, from 9,717,538 to 9,751,607. Almost
all of the added records name no organization, and 12,847,286 of the roles
with no organization point to an insurance network instead of a place of
work.

**The organization.** A practice, group, hospital or health system. The
directory lists them, but for pharmacies it does not say what kind they are. It
holds a record for 108,637 of the 109,203 active pharmacies in NPPES, and 0
of its 2,058,500 organization records carries a pharmacy taxonomy code. You
can find a pharmacy if you already know its NPI. You cannot ask for every
pharmacy near a patient.

**The location.** Where care happens. Records often carry more than one
address, and the first one listed is frequently the billing address. Reading
the first address instead of the physical one put 63,194 of 2,058,500
organizations in a different state. Against the NPPES practice location, the
physical address agreed for 54,551 of the 61,696 that moved and are in NPPES;
the first address agreed for 1,061. AINPI now
reads the address marked as physical; the national file does not say which
of several physical addresses is the main one.

**The endpoint.** The web address where an organization's records system
answers FHIR requests. Of 111,259 FHIR endpoints in the directory, 16,247
(14.6%) name the organization they belong to. The other 95,012 are addresses
with no owner on record. EHR vendors publish files that name the
organization behind 61,161 of those 95,012.

One more part sits outside this picture and outside the directory's reach:
the health plan. The release names 997 health-plan organizations and 7,575
plans, and none of those organizations carries an endpoint.
This has started to change. In CMS's 2026-12-02 export, 489 of 784
health-plan organizations and 5,925 plans carry an endpoint.

## What happens when you add sources

![Each source you add connects more clinicians, with less certainty](https://ainpi.dev/articles/what-a-provider-record-is-made-of/fig2-sources-added.png)

The second figure follows one question through the five parts: can this
Pennsylvania clinician's records be reached over FHIR?

Using the national directory alone, 1,907 of 227,917 can (0.8%). Add the EHR
vendor files that name a specific NPI next to a web address, and it is 6,555
(2.9%). Up to that point every link is a published statement by someone in a
position to know it.

After that, the evidence changes kind. Vendor files that list more than 10
NPIs for one address are practice-wide lists: the NPI is there, but the file
does not show that this address serves this organization. Matching
organizations to vendor brands by alias, name or state is inference. So is
reaching a clinician through the group CMS says they bill through. With all
of it, 50,880 clinicians (22.3%) reach an endpoint. Most of the gain comes
from lists and matches, not exact statements.

Both numbers are true. They answer different questions. 2.9% is the share
where the link is an exact, published statement. 22.3% is what is worth
checking first. Neither number tests whether the endpoint responds.

## Why one source is not enough, and two is not a fix

Each source is authoritative for some facts and silent or wrong about others:

| Fact | Who knows it first | What goes wrong if you use only the directory |
| --- | --- | --- |
| Who the clinician is | NPPES | Little; this is the directory's strongest part |
| Whether they are excluded | OIG LEIE and SAM.gov | Not the directory's job; and a federal list can be wrong too |
| Where they work | The practice, its payers, CMS enrollment | 56% of Pennsylvania clinicians have no role |
| What kind of organization | NPPES taxonomy | 0 organization records carry a pharmacy taxonomy code |
| Where care happens | NPPES and enrollment practice address | First address listed is often for billing |
| Where to send a records request | EHR vendors | 85% of FHIR endpoints have no owner on record |

A second source is not a correction. It is a second opinion, with its own
errors. Federal exclusion lists are a good example. An earlier AINPI audit
found four excluded NPIs that appeared to bill Medicare after exclusion.
Three were false matches: the SAM.gov record carried an NPI that belonged to
someone other than the named party. Checking each name against the primary
records by hand caught it. Taking the list at its word would have flagged
three clinicians for exclusions that belonged to someone else.

Matching across sources creates errors of its own. AINPI's first attempt to
group Pennsylvania organizations into health systems followed the
directory's affiliation links. The links mostly describe retail pharmacy
corporate structure, and following them put an unrelated hospital into one
large system. Grouping now uses the parent organization recorded in NPPES
first and labels name matching as inference.

## What to do instead

Model the fact, not the record. For each fact you keep, store four things:
the value, the source, the date you read it, and how the link was made
(stated by the source, or matched by you). Then:

1. **Pick an authority per fact, not per file.** NPPES for identity, the
   exclusion lists for sanctions, the practice or enrollment for employment,
   the vendor for the endpoint.
2. **Keep disagreement visible.** When two sources differ, show both with
   their dates. A silent overwrite hides the one case a reviewer needed to
   see.
3. **Report confidence with every count.** "22.3% reachable" and "2.9%
   reachable by published attribution" are both correct. Publishing only the
   first overstates what anyone can do with it.
4. **Treat a zero as a question.** A check that returns nothing may mean
   nothing is there or that the check did not look. Before reporting zero,
   confirm the query read the field it was looking in.

The date matters as much as the value. On 2026-12-15, the SAM.gov copy AINPI
was reading turned out to be an extract from the end of April. AINPI
reloaded it from the 2026-12-17 extract three days later. A list's own date
and the day you read it are different facts. AINPI's provider pages treat
"no match" against an exclusion list more than 45 days old as not checked.
A match still counts.

None of this needs new data from CMS. Most of the sources above are public
today: NPPES, the two exclusion lists, the EHR vendor files and the CMS
enrollment files. Payer credentialing and state licensure are not one public
file. What is missing is the habit of keeping track of which source said
what.

To see the five parts for one provider, open ainpi.dev/provider/ followed by
the NPI, or search by name at [ainpi.dev/npd](https://ainpi.dev/npd). Each
fact on that page names its source, and the source's date where one is
known. A source that could not be read says "not checked" rather than "none
found".

## Method and limits

- Directory figures come from the CMS National Provider Directory release
  2026-10-07, measured by AINPI. Pennsylvania figures are from the
  [Pennsylvania connectivity ledger](https://ainpi.dev/states/pa/connectivity),
  which publishes every tier.
- The pharmacy figures are from
  [Pharmacies in the National Directory](https://ainpi.dev/articles/pharmacies-in-the-national-directory),
  using an NPPES snapshot from February 2026.
- The 63,194 count compares the two address rules on the same release,
  measured when AINPI changed its own reader on 2026-10-26. The physical-address
  rule is not perfect either: about 5,300 organizations move to Minnesota
  under it that NPPES places elsewhere.
- The 2.9% and 22.3% use the current ledger method. They are not
  comparable with the 15.8% in the 2026-10-14 update.
- The SAM.gov example is from an audit of the 2026-05-08 release.
- The role counts for 2026-11-03 and 2026-12-10 and the health-plan counts
  for 2026-12-02 come from AINPI's own measurements of CMS's export files for
  those dates. The other directory figures are still from 2026-10-07.
- "Reaches an endpoint" means an endpoint is on record for the organization.
  None of these counts tests whether the endpoint responds.

AINPI is independent research on public data. It is not produced, reviewed or
endorsed by CMS. Questions or corrections: Eugene Vestel, gene@fhiriq.com.
Method and code are open at
[github.com/FHIR-IQ/AINPI](https://github.com/FHIR-IQ/AINPI). Check any
number here against the primary source before you rely on it.
