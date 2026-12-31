/**
 * Hand-crafted XFA fixtures (pure dynamic XFA, hybrid XFA + AcroForm, plus
 * unsupported / external-reference cases). XFA packets are real stream objects
 * in the AcroForm /XFA array: (template) and (datasets), compressed by pdf-lib.
 */
import {
  PDFBool,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  rgb,
} from 'pdf-lib';

const PAGE = { width: 612, height: 792 };
const FIXED_DATE = new Date('2026-01-01T00:00:00.000Z');

export const XFA_INITIAL = Object.freeze({
  xfa: {
    fullName: 'Ada Lovelace',
    quantity: '3',
    startDate: '2026-12-31',
    subscribe: true,
    contactMethod: 'Phone',
    country: 'United Kingdom',
    referenceCode: 'REF-777',
    notes: 'Initial XFA note',
    priority: 'Normal',
    newsletter: true,
  },
  hybridAcroForm: {
    fullName: 'Grace Hopper',
    quantity: '3',
    startDate: '2026-12-31',
    subscribe: true,
    contactMethod: 'Phone',
    country: 'United Kingdom',
    referenceCode: 'REF-777',
    notes: 'Initial XFA note',
    priority: 'Normal',
    newsletter: true,
  },
  hybridXfa: {
    fullName: 'Ada Lovelace',
    quantity: '3',
    startDate: '2026-12-31',
    subscribe: true,
    contactMethod: 'Phone',
    country: 'Canada',
    referenceCode: 'REF-777',
    notes: 'Initial XFA note',
    priority: 'Normal',
    newsletter: true,
  },
  divergentFields: ['fullName', 'country'],
});

function templateXml({ externalRefs = false } = {}) {
  const externalBlock = externalRefs
    ? `      <draw name="externalReference" w="420" h="28">
        <value>
          <text>External resource reference (must never be fetched): https://example.invalid/xfa-logo.png</text>
        </value>
        <value>
          <image href="https://example.invalid/xfa-logo.png" contentType="image/png"/>
        </value>
      </draw>
`
    : '';
  return `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/">
  <subform name="form1" layout="tb">
    <pageSet>
      <pageArea name="page1" size="612 792">
        <medium stock="letter" short="612" long="792"/>
        <contentArea x="48" y="72" w="516" h="648"/>
      </pageArea>
      <pageArea name="page2" size="612 792">
        <medium stock="letter" short="612" long="792"/>
        <contentArea x="48" y="72" w="516" h="648"/>
      </pageArea>
    </pageSet>
    <!-- page 1 fields -->
    <subform name="page1Fields" layout="tb">
${externalBlock}      <field name="fullName" w="420" h="24">
        <caption placement="top"><value><text>Full name</text></value></caption>
        <ui><textEdit/></ui>
        <value><text>Ada Lovelace</text></value>
        <bind match="dataRef" ref="$record.form1.fullName"/>
      </field>
      <field name="quantity" w="180" h="24">
        <caption placement="top"><value><text>Quantity</text></value></caption>
        <ui><numericEdit/></ui>
        <value><integer>3</integer></value>
        <bind match="dataRef" ref="$record.form1.quantity"/>
      </field>
      <field name="startDate" w="220" h="24">
        <caption placement="top"><value><text>Start date</text></value></caption>
        <ui><dateTimeEdit/></ui>
        <format><picture>date{YYYY-MM-DD}</picture></format>
        <value><date>2026-12-31</date></value>
        <bind match="dataRef" ref="$record.form1.startDate"/>
      </field>
      <field name="subscribe" w="260" h="22">
        <caption placement="right"><value><text>Subscribe to updates</text></value></caption>
        <ui><checkButton/></ui>
        <value><integer>1</integer></value>
        <bind match="dataRef" ref="$record.form1.subscribe"/>
      </field>
      <exclGroup name="contactMethod" w="420" h="70">
        <caption placement="top"><value><text>Preferred contact method</text></value></caption>
        <field name="Email" type="boolean" w="120" h="20">
          <caption placement="right"><value><text>Email</text></value></caption>
          <ui><checkButton shape="round"/></ui>
          <value><integer>0</integer></value>
          <bind match="dataRef" ref="$record.form1.contactMethod.Email"/>
        </field>
        <field name="Phone" type="boolean" w="120" h="20">
          <caption placement="right"><value><text>Phone</text></value></caption>
          <ui><checkButton shape="round"/></ui>
          <value><integer>1</integer></value>
          <bind match="dataRef" ref="$record.form1.contactMethod.Phone"/>
        </field>
        <field name="Post" type="boolean" w="120" h="20">
          <caption placement="right"><value><text>Post</text></value></caption>
          <ui><checkButton shape="round"/></ui>
          <value><integer>0</integer></value>
          <bind match="dataRef" ref="$record.form1.contactMethod.Post"/>
        </field>
      </exclGroup>
      <field name="country" w="320" h="24">
        <caption placement="top"><value><text>Country</text></value></caption>
        <ui><choiceList><open>1</open></choiceList></ui>
        <items>
          <text>United Kingdom</text>
          <text>United States</text>
          <text>Canada</text>
          <text>Germany</text>
        </items>
        <value><text>United Kingdom</text></value>
        <bind match="dataRef" ref="$record.form1.country"/>
      </field>
    </subform>
    <!-- page 2 fields -->
    <subform name="page2Fields" layout="tb">
      <breakBefore targetType="pageArea" target="page2"/>
      <field name="referenceCode" w="240" h="24">
        <caption placement="top"><value><text>Reference code</text></value></caption>
        <ui><textEdit/></ui>
        <value><text>REF-777</text></value>
        <bind match="dataRef" ref="$record.form1.referenceCode"/>
      </field>
      <field name="notes" w="420" h="70">
        <caption placement="top"><value><text>Notes</text></value></caption>
        <ui><textEdit multiLine="1"/></ui>
        <value><text>Initial XFA note</text></value>
        <bind match="dataRef" ref="$record.form1.notes"/>
      </field>
      <field name="priority" w="260" h="24">
        <caption placement="top"><value><text>Priority</text></value></caption>
        <ui><choiceList><open>1</open></choiceList></ui>
        <items>
          <text>Low</text>
          <text>Normal</text>
          <text>High</text>
        </items>
        <value><text>Normal</text></value>
        <bind match="dataRef" ref="$record.form1.priority"/>
      </field>
      <field name="newsletter" w="260" h="22">
        <caption placement="right"><value><text>Newsletter</text></value></caption>
        <ui><checkButton/></ui>
        <value><integer>1</integer></value>
        <bind match="dataRef" ref="$record.form1.newsletter"/>
      </field>
    </subform>
  </subform>
</template>`;
}

/**
 * Hybrid fixtures are shown/saved as the AcroForm view. PDF.js updateXFA
 * synchronises simple name-bound fields between the AcroForm fields and flat
 * datasets elements, so the hybrid packets mirror the real hybrid-test.pdf
 * sample structure while the AcroForm widgets carry the richer control set.
 */
function hybridTemplateXml(values) {
  const fields = [
    ['fullName', values.fullName],
    ['quantity', values.quantity],
    ['startDate', values.startDate],
    ['subscribe', values.subscribe ? '1' : '0'],
    ['contactMethod', values.contactMethod],
    ['country', values.country],
    ['referenceCode', values.referenceCode],
    ['notes', values.notes],
    ['priority', values.priority],
    ['newsletter', values.newsletter ? '1' : '0'],
  ];
  return `<xfa:template xmlns:xfa="http://www.xfa.org/schema/xfa-template/3.3/"><form1>${fields
    .map(([name, value]) => `<field name="${name}"><value><text>${value}</text></value></field>`)
    .join('')}</form1></xfa:template>`;
}

function hybridDatasetsXml(values) {
  const fields = [
    ['fullName', values.fullName],
    ['quantity', values.quantity],
    ['startDate', values.startDate],
    ['subscribe', values.subscribe ? '1' : '0'],
    ['contactMethod', values.contactMethod],
    ['country', values.country],
    ['referenceCode', values.referenceCode],
    ['notes', values.notes],
    ['priority', values.priority],
    ['newsletter', values.newsletter ? '1' : '0'],
  ];
  return `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><form1>${fields
    .map(([name, value]) => `<${name}>${value}</${name}>`)
    .join('')}</form1></xfa:datasets>`;
}

function datasetsXml(values) {
  const bool = (value) => (value ? '1' : '0');
  return `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
  <xfa:data>
    <form1>
      <fullName>${values.fullName}</fullName>
      <quantity>${values.quantity}</quantity>
      <startDate>${values.startDate}</startDate>
      <subscribe>${bool(values.subscribe)}</subscribe>
      <contactMethod>
        <Email>${values.contactMethod === 'Email' ? '1' : '0'}</Email>
        <Phone>${values.contactMethod === 'Phone' ? '1' : '0'}</Phone>
        <Post>${values.contactMethod === 'Post' ? '1' : '0'}</Post>
      </contactMethod>
      <country>${values.country}</country>
      <referenceCode>${values.referenceCode}</referenceCode>
      <notes>${values.notes}</notes>
      <priority>${values.priority}</priority>
      <newsletter>${bool(values.newsletter)}</newsletter>
    </form1>
  </xfa:data>
</xfa:datasets>`;
}

const PLACEHOLDER_TEMPLATE = `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/">
  <subform name="placeholder" layout="tb">
    <draw name="placeholderMessage" w="420" h="40">
      <value><text>Please open this form in Adobe Acrobat Reader to fill it out.</text></value>
    </draw>
  </subform>
</template>`;

const PLACEHOLDER_DATASETS = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
  <xfa:data><placeholder/></xfa:data>
</xfa:datasets>`;

const DATASETS_ONLY = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">
  <xfa:data><form1><fullName>Datasets only</fullName></form1></xfa:data>
</xfa:datasets>`;

function attachXfaPackets(doc, acroFormDict, packets) {
  const ctx = doc.context;
  const array = ctx.obj([]);
  // PDF.js expects the standard multi-packet /XFA array wrapped by
  // xdp:xdp opening/closing packets; inner packets have no XML declaration.
  const allPackets = [
    {
      name: 'xdp:xdp',
      xml: '<?xml version="1.0" encoding="UTF-8"?>\n<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">',
    },
    ...packets,
    { name: '</xdp:xdp>', xml: '</xdp:xdp>' },
  ];
  for (const packet of allPackets) {
    const stream = ctx.flateStream(packet.xml);
    const ref = ctx.register(stream);
    array.push(PDFString.of(packet.name));
    array.push(ref);
  }
  acroFormDict.set(PDFName.of('XFA'), array);
}

function drawPhysicalHeader(page, fontBold, font, title, subtitle) {
  page.drawRectangle({ x: 0, y: PAGE.height - 96, width: PAGE.width, height: 96, color: rgb(0.11, 0.31, 0.72) });
  page.drawText('PDFReader QA - XFA fixture', { x: 48, y: PAGE.height - 40, size: 10, font, color: rgb(1, 1, 1) });
  page.drawText(title, { x: 48, y: PAGE.height - 64, size: 18, font: fontBold, color: rgb(1, 1, 1) });
  page.drawText(subtitle, { x: 48, y: PAGE.height - 82, size: 10, font, color: rgb(0.9, 0.94, 1) });
}

async function createBaseDoc(title, subject, pages, headers) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(title);
  doc.setAuthor('PDFReader QA');
  doc.setSubject(subject);
  doc.setCreator('qa/fixtures/generate.js');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  const pageList = [];
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage([PAGE.width, PAGE.height]);
    drawPhysicalHeader(page, fontBold, font, headers[i].title, headers[i].subtitle);
    page.drawText('This physical page backs an XFA template; the XFA representation contains the interactive controls.', {
      x: 48,
      y: 96,
      size: 9,
      font,
      color: rgb(0.35, 0.38, 0.44),
    });
    pageList.push(page);
  }
  return { doc, font, fontBold, pages: pageList };
}

async function buildPureDynamic({ datasets, externalRefs = false, title, subject }) {
  const { doc, fontBold, font, pages } = await createBaseDoc(
    title,
    subject,
    2,
    [
      { title: 'Dynamic XFA form - Page 1', subtitle: 'Text, numeric, date, checkbox, radio and dropdown controls' },
      { title: 'Dynamic XFA form - Page 2', subtitle: 'Second page with additional controls' },
    ],
  );
  const ctx = doc.context;
  doc.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
  const acroForm = ctx.obj({ Fields: ctx.obj([]) });
  doc.catalog.set(PDFName.of('AcroForm'), acroForm);
  const packets = [
    { name: 'template', xml: templateXml({ externalRefs }) },
    { name: 'datasets', xml: datasetsXml(datasets) },
  ];
  attachXfaPackets(doc, acroForm, packets);
  // Separate external references fixture also carries a URI link (never fetched on open).
  if (externalRefs) {
    for (const page of pages) {
      const annots = ctx.obj([]);
      const link = ctx.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Link'),
        Rect: ctx.obj([48, 60, 320, 82]),
        Border: ctx.obj([0, 0, 0]),
        A: ctx.obj({
          Type: PDFName.of('Action'),
          S: PDFName.of('URI'),
          URI: PDFString.of('https://example.invalid/xfa-external-link'),
        }),
      });
      annots.push(ctx.register(link));
      page.node.set(PDFName.of('Annots'), annots);
    }
  }
  void fontBold;
  // pdf-lib's save() with updateFieldAppearances:true calls getForm(), which
  // deletes /XFA. We never call getForm() on pure XFA docs, so preserve packets.
  return Buffer.from(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function buildHybrid() {
  const { doc, font, fontBold, pages } = await createBaseDoc(
    'Hybrid XFA + AcroForm fixture',
    'Hybrid PDF with both XFA packets and real AcroForm fields using the same field names; fullName and country intentionally diverge',
    2,
    [
      { title: 'Hybrid XFA + AcroForm - Page 1', subtitle: 'XFA and AcroForm values differ for fullName and country' },
      { title: 'Hybrid XFA + AcroForm - Page 2', subtitle: 'Additional shared fields' },
    ],
  );
  const form = doc.getForm();
  const a = XFA_INITIAL.hybridAcroForm;
  const [page1, page2] = pages;

  const addText = (page, name, value, x, y) => {
    const field = form.createTextField(name);
    field.setText(value);
    field.addToPage(page, {
      x, y, width: 250, height: 24, font, fontSize: 10,
      borderWidth: 1, borderColor: rgb(0.45, 0.5, 0.58), backgroundColor: rgb(1, 1, 1),
    });
  };
  addText(page1, 'fullName', a.fullName, 60, 620);
  addText(page1, 'quantity', a.quantity, 60, 560);
  addText(page1, 'startDate', a.startDate, 60, 500);
  addText(page1, 'referenceCode', a.referenceCode, 60, 320);
  addText(page2, 'notes', a.notes, 360, 620);

  const subscribe = form.createCheckBox('subscribe');
  subscribe.addToPage(page1, { x: 60, y: 440, width: 16, height: 16 });
  if (a.subscribe) subscribe.check();

  const contact = form.createRadioGroup('contactMethod');
  const radioY = { Email: 390, Phone: 360, Post: 330 };
  for (const option of ['Email', 'Phone', 'Post']) {
    contact.addOptionToPage(option, page1, { x: 60, y: radioY[option], width: 14, height: 14 });
  }
  contact.select(a.contactMethod);

  const country = form.createDropdown('country');
  country.addOptions(['United Kingdom', 'United States', 'Canada', 'Germany']);
  country.select(a.country);
  country.addToPage(page1, { x: 60, y: 260, width: 250, height: 24, font, fontSize: 10 });

  const priority = form.createDropdown('priority');
  priority.addOptions(['Low', 'Normal', 'High']);
  priority.select(a.priority);
  priority.addToPage(page2, { x: 360, y: 560, width: 200, height: 24, font, fontSize: 10 });

  const newsletter = form.createCheckBox('newsletter');
  newsletter.addToPage(page2, { x: 360, y: 510, width: 16, height: 16 });
  if (a.newsletter) newsletter.check();

  // Keep physical labels readable in a plain viewer as well.
  page1.drawText('fullName / quantity / startDate / subscribe / contactMethod / country / referenceCode', { x: 60, y: 220, size: 9, font, color: rgb(0.35, 0.38, 0.44) });
  page2.drawText('notes / priority / newsletter', { x: 360, y: 470, size: 9, font, color: rgb(0.35, 0.38, 0.44) });
  void fontBold;

  const packets = [
    { name: 'template', xml: hybridTemplateXml(XFA_INITIAL.hybridXfa) },
    { name: 'datasets', xml: hybridDatasetsXml(XFA_INITIAL.hybridXfa) },
  ];
  form.updateFieldAppearances(font);
  doc.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
  // Attach XFA last: some pdf-lib form operations access getForm()/formCache,
  // which would delete /XFA. save() must also skip updateFieldAppearances.
  attachXfaPackets(doc, form.acroForm.dict, packets);
  return Buffer.from(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function buildPlaceholderOnly() {
  const { doc } = await createBaseDoc(
    'XFA placeholder-only fixture',
    'XFA template contains only a generic viewer placeholder and no usable fields',
    1,
    [{ title: 'XFA placeholder-only', subtitle: 'Generic placeholder text; not a renderable dynamic form' }],
  );
  const ctx = doc.context;
  doc.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
  const acroForm = ctx.obj({ Fields: ctx.obj([]) });
  doc.catalog.set(PDFName.of('AcroForm'), acroForm);
  attachXfaPackets(doc, acroForm, [
    { name: 'template', xml: PLACEHOLDER_TEMPLATE },
    { name: 'datasets', xml: PLACEHOLDER_DATASETS },
  ]);
  return Buffer.from(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

async function buildMissingTemplate() {
  const { doc } = await createBaseDoc(
    'XFA datasets-only (missing template) fixture',
    'XFA packets have no template; engine must report a clear unsupported explanation',
    1,
    [{ title: 'XFA without template', subtitle: 'No template packet: unsupported XFA fallback case' }],
  );
  const ctx = doc.context;
  doc.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
  const acroForm = ctx.obj({ Fields: ctx.obj([]) });
  doc.catalog.set(PDFName.of('AcroForm'), acroForm);
  attachXfaPackets(doc, acroForm, [{ name: 'datasets', xml: DATASETS_ONLY }]);
  return Buffer.from(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

export const XFA_BUILDERS = {
  'xfa-dynamic.pdf': () =>
    buildPureDynamic({
      datasets: XFA_INITIAL.xfa,
      title: 'Pure dynamic XFA multipage fixture',
      subject: 'Dynamic XFA template with text, numeric, date, checkbox, radio and dropdown fields on two pages',
    }),
  'xfa-hybrid.pdf': () => buildHybrid(),
  'xfa-external-refs.pdf': () =>
    buildPureDynamic({
      datasets: XFA_INITIAL.xfa,
      externalRefs: true,
      title: 'XFA dynamic fixture with external resource references',
      subject: 'Dynamic XFA with https://example.invalid image and link references that must never be fetched',
    }),
  'xfa-placeholder-only.pdf': () => buildPlaceholderOnly(),
  'xfa-missing-template.pdf': () => buildMissingTemplate(),
};

function streamText(doc, obj) {
  const resolved = obj && obj.constructor && obj.constructor.name === 'PDFRef' ? doc.context.lookup(obj) : obj;
  if (!resolved) return '';
  try {
    if (resolved instanceof PDFRawStream) {
      return Buffer.from(decodePDFRawStream(resolved).decode()).toString('utf8');
    }
    if (typeof resolved.getContents === 'function') return Buffer.from(resolved.getContents()).toString('utf8');
    if (typeof resolved.decodeText === 'function') return resolved.decodeText();
  } catch {
    return '';
  }
  return '';
}

export async function verifyXfaFixture(name, pdfBytes) {
  const problems = [];
  const doc = await PDFDocument.load(pdfBytes);
  if (doc.getPageCount() !== (name === 'xfa-dynamic.pdf' || name === 'xfa-hybrid.pdf' || name === 'xfa-external-refs.pdf' ? 2 : 1)) {
    problems.push(`unexpected page count ${doc.getPageCount()}`);
  }
  const rawAcro = doc.catalog.get(PDFName.of('AcroForm'));
  const acro = rawAcro && rawAcro.constructor.name === 'PDFRef' ? doc.context.lookup(rawAcro) : rawAcro;
  if (!acro) {
    problems.push('missing AcroForm dictionary');
  } else {
    const xfaRaw = acro.get(PDFName.of('XFA'));
    const xfa = xfaRaw && xfaRaw.constructor.name === 'PDFRef' ? doc.context.lookup(xfaRaw) : xfaRaw;
    const names = [];
    const xmls = [];
    if (xfa && Array.isArray(xfa.asArray ? xfa.asArray() : [])) {
      const arr = xfa.asArray();
      for (let i = 0; i + 1 < arr.length; i += 2) {
        names.push(streamText(doc, arr[i]));
        const xml = streamText(doc, arr[i + 1]);
        xmls.push(xml);
        if (!xml.trim()) problems.push(`empty XFA packet ${i / 2}`);
      }
    } else {
      const xml = streamText(doc, xfaRaw);
      if (xml.trim()) {
        names.push('xdp');
        xmls.push(xml);
      }
    }
    if (!xmls.length) problems.push('XFA packets missing');
    const joined = xmls.join('\n');
    if (name !== 'xfa-missing-template.pdf' && !joined.includes('<template') && !joined.includes('<xfa:template')) {
      problems.push('template packet missing');
    }
    if (!joined.includes('datasets')) problems.push('datasets packet missing');
    if (name === 'xfa-dynamic.pdf' || name === 'xfa-hybrid.pdf' || name === 'xfa-external-refs.pdf') {
      for (const field of ['fullName', 'quantity', 'startDate', 'subscribe', 'contactMethod', 'country', 'referenceCode', 'notes', 'priority', 'newsletter']) {
        if (!joined.includes(`name="${field}"`) && !joined.includes(`<${field}>`)) {
          problems.push(`missing XFA field/value ${field}`);
        }
      }
    }
    if (name === 'xfa-external-refs.pdf' && !joined.includes('https://example.invalid/xfa-logo.png')) {
      problems.push('missing external resource reference');
    }
  }

  if (name === 'xfa-hybrid.pdf') {
    // pdf-lib's getForm() warns and deletes /XFA from this in-memory copy only;
    // suppress the self-check noise (the saved bytes were verified above).
    const originalWarn = console.warn;
    console.warn = () => {};
    let form;
    try {
      form = doc.getForm();
    } finally {
      console.warn = originalWarn;
    }
    const check = (label, actual, expected) => {
      if (actual !== expected) problems.push(`${label}: got ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}`);
    };
    check('acro fullName', form.getTextField('fullName').getText(), XFA_INITIAL.hybridAcroForm.fullName);
    check('acro quantity', form.getTextField('quantity').getText(), '3');
    check('acro startDate', form.getTextField('startDate').getText(), '2026-12-31');
    check('acro subscribe', form.getCheckBox('subscribe').isChecked(), true);
    check('acro contactMethod', form.getRadioGroup('contactMethod').getSelected(), 'Phone');
    check('acro country', form.getDropdown('country').getSelected()[0], 'United Kingdom');
    check('acro referenceCode', form.getTextField('referenceCode').getText(), 'REF-777');
    check('acro notes', form.getTextField('notes').getText(), 'Initial XFA note');
    check('acro priority', form.getDropdown('priority').getSelected()[0], 'Normal');
    check('acro newsletter', form.getCheckBox('newsletter').isChecked(), true);
    if (XFA_INITIAL.hybridAcroForm.fullName === XFA_INITIAL.hybridXfa.fullName) {
      problems.push('hybrid fullName must diverge');
    }
    if (XFA_INITIAL.hybridAcroForm.country === XFA_INITIAL.hybridXfa.country) {
      problems.push('hybrid country must diverge');
    }
  } else if (acro && acro.has(PDFName.of('Fields'))) {
    const fieldsRaw = acro.get(PDFName.of('Fields'));
    const fieldsArray = fieldsRaw && fieldsRaw.constructor.name === 'PDFRef' ? doc.context.lookup(fieldsRaw) : fieldsRaw;
    const count = fieldsArray && typeof fieldsArray.size === 'function' ? fieldsArray.size() : 0;
    if (count > 0) problems.push(`pure XFA fixture should have no AcroForm fields, found ${count}`);
  }

  if (problems.length) throw new Error(`XFA fixture ${name} failed self-check:\n - ${problems.join('\n - ')}`);
}

export const XFA_FIXTURE_MANIFEST = {
  'xfa-dynamic.pdf': { title: 'Pure dynamic XFA multipage fixture', pages: 2, kind: 'dynamic' },
  'xfa-hybrid.pdf': { title: 'Hybrid XFA + AcroForm multipage fixture', pages: 2, kind: 'hybrid' },
  'xfa-external-refs.pdf': { title: 'Dynamic XFA fixture with external resource references', pages: 2, kind: 'dynamic' },
  'xfa-placeholder-only.pdf': { title: 'Placeholder-only XFA fixture', pages: 1, kind: 'dynamic-unsupported' },
  'xfa-missing-template.pdf': { title: 'XFA datasets-only fixture without template', pages: 1, kind: 'unsupported' },
};
