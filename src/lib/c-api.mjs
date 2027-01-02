/**
 * Parse the public C API header into function reference entries.
 *
 * The header is the source of truth for the C API: each `RNP_API` declaration
 * keeps the doc comment immediately above it. The parser is intentionally
 * conservative so it can run on any release tag without compiling the header.
 */
export function parseCApi(source) {
  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const entries = [];
  let doc = '';
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('/**')) {
      const block = [];
      let j = i;
      while (j < lines.length) {
        block.push(lines[j]);
        if (lines[j].includes('*/')) break;
        j += 1;
      }
      doc = cleanDoc(block.join('\n'));
      i = j + 1;
      continue;
    }

    if (trimmed.startsWith('RNP_API')) {
      let declaration = line;
      let j = i;
      while (!declaration.includes(';') && j + 1 < lines.length) {
        j += 1;
        declaration += ` ${lines[j].trim()}`;
      }
      const signature = declaration.replace(/\s+/g, ' ').trim();
      const match = signature.match(/\b(rnp_[A-Za-z0-9_]+)\s*\(/);
      if (match) {
        entries.push({ name: match[1], signature, doc });
      }
      doc = '';
      i = j + 1;
      continue;
    }

    // Preprocessor lines may sit between a doc comment and its declaration.
    if (trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('/*') &&
        !trimmed.startsWith('#')) {
      doc = '';
    }
    i += 1;
  }

  return entries;
}

export function cleanDoc(block) {
  return block
    .replace(/^\/\*\*/, '')
    .replace(/\*\/\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const CATEGORIES = [
  {
    id: 'ffi',
    title: 'FFI context and utilities',
    matches: (name) =>
      /^rnp_(ffi_|get_|set_|log_|version|backend|supports|supported|calculate_|locate_|detect_|guess_|request_password|resource_|is_|enable_debug|disable_debug|identifier_|backup_|result_to_string)/.test(
        name,
      ) &&
      !/^rnp_get_(security_|last_security_|fips_|public_key_count|secret_key_count|public_key_data|secret_key_data)/.test(
        name,
      ) &&
      name !== 'rnp_is_fips_mode_enabled',
  },
  {
    id: 'keys',
    title: 'Keys and keyrings',
    matches: (name) =>
      name.startsWith('rnp_key_') ||
      /^rnp_(load_keys|save_keys|import_keys|unload_keys)$/.test(name) ||
      /^rnp_get_(public_key_count|secret_key_count|public_key_data|secret_key_data)$/.test(
        name,
      ),
  },
  {
    id: 'security',
    title: 'Security policy and FIPS',
    matches: (name) =>
      /^rnp_(add_security_rule|remove_security_rule|security_evaluate_subject|explain_security_|load_security_policy_|get_security_|get_last_security_policy_error|get_fips_provider_status|is_fips_mode_enabled)/.test(
        name,
      ),
  },
  {
    id: 'keygen',
    title: 'Key generation',
    matches: (name) => /^rnp_(generate_key|op_generate_)/.test(name),
  },
  {
    id: 'sign',
    title: 'Signing',
    matches: (name) => name.startsWith('rnp_op_sign_'),
  },
  {
    id: 'verify',
    title: 'Verification and decryption',
    matches: (name) =>
      name.startsWith('rnp_op_verify_') ||
      name === 'rnp_verify_detached_batch' ||
      name === 'rnp_decrypt',
  },
  {
    id: 'encrypt',
    title: 'Encryption',
    matches: (name) => name.startsWith('rnp_op_encrypt_'),
  },
  {
    id: 'signatures',
    title: 'Signatures and user IDs',
    matches: (name) =>
      name.startsWith('rnp_signature_') ||
      name.startsWith('rnp_uid_') ||
      name === 'rnp_import_signatures',
  },
  {
    id: 'io',
    title: 'Input, output and buffers',
    matches: (name) =>
      /^rnp_(input_|output_|buffer_)/.test(name),
  },
  {
    id: 'dump',
    title: 'Armor and packet inspection',
    matches: (name) =>
      /^rnp_(dump_|enarmor$|dearmor$)/.test(name) ||
      name === 'rnp_dump_packets_to_json',
  },
  {
    id: 'tokens',
    title: 'Tokens and passphrase splitting',
    matches: (name) =>
      name.startsWith('rnp_token_') || name.startsWith('rnp_passphrase_'),
  },
  {
    id: 'recipients',
    title: 'Recipients and session keys',
    matches: (name) =>
      name.startsWith('rnp_recipient_') || name.startsWith('rnp_symenc_'),
  },
  {
    id: 'entropy',
    title: 'Entropy encoding',
    matches: (name) => name.startsWith('rnp_entropy_'),
  },
];

export function categoryFor(name) {
  return CATEGORIES.find((category) => category.matches(name)) ?? {
    id: 'other',
    title: 'Other',
  };
}

/**
 * Group parsed entries by API family, preserving header order within each
 * group. Groups are returned in category display order followed by "Other".
 */
export function groupCApi(entries) {
  const groups = new Map();
  for (const category of [...CATEGORIES, { id: 'other', title: 'Other' }]) {
    groups.set(category.id, { id: category.id, title: category.title, functions: [] });
  }
  for (const entry of entries) {
    const category = categoryFor(entry.name);
    const key = groups.has(category.id) ? category.id : 'other';
    groups.get(key).functions.push(entry);
  }
  return [...groups.values()].filter((group) => group.functions.length > 0);
}

/** Turn a doc comment into plain text paragraphs safe to render as text. */
export function docParagraphs(doc) {
  if (!doc) return [];
  return doc
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}
