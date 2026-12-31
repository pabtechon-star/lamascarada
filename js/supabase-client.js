/* ============================================================================
   CLIENTE SUPABASE (Auth, PostgreSQL, Storage y Realtime)
   ----------------------------------------------------------------------------
   Usa exclusivamente la clave pública (anon / publishable).
   Todas las consultas respetan las políticas RLS definidas en supabase/schema.sql.
   ============================================================================ */

(function () {
  let client = null;
  let realtimeChannel = null;

  function initClient() {
    const cfg = window.APP_CONFIG.getSupabaseConfig();
    if (!cfg.configured || !window.supabase || typeof window.supabase.createClient !== 'function') {
      client = null;
      return null;
    }
    client = window.supabase.createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    return client;
  }

  function getClient() {
    return client;
  }

  function isConfigured() {
    return Boolean(client);
  }

  /* --------------------------------------------------------------------------
     Autenticación
     -------------------------------------------------------------------------- */
  async function getSession() {
    if (!client) return null;
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  }

  async function signUp(email, password, displayName) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName || '' },
      },
    });
    if (error) throw error;
    return data;
  }

  async function signIn(email, password) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    if (!client) return;
    unsubscribeRealtime();
    const { error } = await client.auth.signOut();
    if (error) throw error;
  }

  async function resetPassword(email) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname,
    });
    if (error) throw error;
    return data;
  }

  function onAuthStateChange(callback) {
    if (!client) return null;
    return client.auth.onAuthStateChange(callback);
  }

  /* --------------------------------------------------------------------------
     Storage (imágenes privadas con URLs firmadas temporales)
     -------------------------------------------------------------------------- */
  async function getSignedUrl(storagePath) {
    if (!client || !storagePath || storagePath.startsWith('idb::')) return null;
    const { data, error } = await client.storage
      .from(window.APP_CONFIG.STORAGE_BUCKET)
      .createSignedUrl(storagePath, 60 * 60 * 6); // 6 horas
    if (error) {
      console.warn('No se pudo firmar URL:', storagePath, error.message);
      return null;
    }
    return data?.signedUrl || null;
  }

  function sanitizeExt(filename) {
    const m = String(filename || '').toLowerCase().match(/\.(jpe?g|png|webp|gif)$/);
    return m ? m[1].replace('jpeg', 'jpg') : 'png';
  }

  async function uploadImage(_userId, coterieId, kind, slotIndex, file) {
    if (!client) throw new Error('Supabase no está configurado.');
    const ext = sanitizeExt(file.name);
    const folder = kind === 'domain' ? 'domain-photos' : 'kindred-portraits';
    // Ruta colaborativa compartida por todos los integrantes de la Coterie
    const path = `${coterieId}/${folder}/slot-${slotIndex}-${Date.now()}.${ext}`;

    const { error: uploadError } = await client.storage
      .from(window.APP_CONFIG.STORAGE_BUCKET)
      .upload(path, file, {
        cacheControl: '3600',
        upsert: true,
        contentType: file.type || `image/${ext}`,
      });
    if (uploadError) throw uploadError;

    const url = await getSignedUrl(path);
    return { path, url };
  }

  async function removeStorageObject(storagePath) {
    if (!client || !storagePath || storagePath.startsWith('idb::')) return;
    await client.storage.from(window.APP_CONFIG.STORAGE_BUCKET).remove([storagePath]);
  }

  async function copyStorageObject(sourcePath, _userId, destCoterieId, kind, slotIndex) {
    if (!client || !sourcePath || sourcePath.startsWith('idb::')) return null;
    const ext = sanitizeExt(sourcePath);
    const folder = kind === 'domain' ? 'domain-photos' : 'kindred-portraits';
    const destPath = `${destCoterieId}/${folder}/slot-${slotIndex}-${Date.now()}.${ext}`;
    const { error } = await client.storage
      .from(window.APP_CONFIG.STORAGE_BUCKET)
      .copy(sourcePath, destPath);
    if (error) {
      console.warn('No se pudo copiar imagen en Storage:', error.message);
      return null;
    }
    const url = await getSignedUrl(destPath);
    return { path: destPath, url };
  }

  /* --------------------------------------------------------------------------
     Base de datos PostgreSQL — CRUD de Coteries
     -------------------------------------------------------------------------- */
  async function listCoteries() {
    if (!client) return [];
    const { data, error } = await client
      .from('coteries')
      .select('id, owner_id, name, coterie_type, created_at, updated_at')
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return (data || []).map((row) => ({
      id: row.id,
      owner_id: row.owner_id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      coterie: { name: row.name || '', coterie_type: row.coterie_type || '' },
    }));
  }

  async function getCoterieFull(coterieId) {
    if (!client) return null;
    const [
      coterieRes,
      domainsRes,
      advRes,
      flawsRes,
      bgRes,
      kindredRes,
      opinionsRes,
      photosRes,
      notesRes,
    ] = await Promise.all([
      client.from('coteries').select('*').eq('id', coterieId).single(),
      client.from('domains').select('*').eq('coterie_id', coterieId),
      client.from('advantages').select('*').eq('coterie_id', coterieId).order('slot_index'),
      client.from('flaws').select('*').eq('coterie_id', coterieId).order('slot_index'),
      client.from('backgrounds').select('*').eq('coterie_id', coterieId).order('slot_index'),
      client.from('kindred').select('*').eq('coterie_id', coterieId).order('slot_index'),
      client.from('kindred_opinions').select('*').eq('coterie_id', coterieId),
      client.from('domain_photos').select('*').eq('coterie_id', coterieId).order('slot_index'),
      client.from('notes').select('*').eq('coterie_id', coterieId).maybeSingle(),
    ]);

    if (coterieRes.error) throw coterieRes.error;
    const c = coterieRes.data;
    const sheet = window.SheetSchema.createEmptyCoterie({
      id: c.id,
      owner_id: c.owner_id,
      created_at: c.created_at,
      updated_at: c.updated_at,
    });

    sheet.coterie = {
      name: c.name || '',
      coterie_type: c.coterie_type || '',
      objectives: c.objectives || '',
      other_traits: c.other_traits || '',
    };

    (domainsRes.data || []).forEach((d) => {
      if (sheet.domains[d.domain_type]) {
        sheet.domains[d.domain_type] = {
          level: window.SheetSchema.clampLevel(d.level),
          description: d.description || '',
        };
      }
    });

    (advRes.data || []).forEach((a) => {
      if (a.slot_index >= 1 && a.slot_index <= window.SheetSchema.TOTAL_ADVANTAGES) {
        sheet.advantages[a.slot_index - 1] = {
          slot_index: a.slot_index,
          name: a.name || '',
          level: window.SheetSchema.clampLevel(a.level),
          details: a.details || '',
        };
      }
    });

    (flawsRes.data || []).forEach((f) => {
      if (f.slot_index >= 1 && f.slot_index <= window.SheetSchema.TOTAL_FLAWS) {
        sheet.flaws[f.slot_index - 1] = {
          slot_index: f.slot_index,
          name: f.name || '',
          level: window.SheetSchema.clampLevel(f.level),
          details: f.details || '',
        };
      }
    });

    (bgRes.data || []).forEach((b) => {
      if (b.slot_index >= 1 && b.slot_index <= window.SheetSchema.TOTAL_BACKGROUNDS) {
        sheet.backgrounds[b.slot_index - 1] = {
          slot_index: b.slot_index,
          name: b.name || '',
          level: window.SheetSchema.clampLevel(b.level),
          details: b.details || '',
        };
      }
    });

    (opinionsRes.data || []).forEach((o) => {
      sheet.kindred_opinions[`${o.from_slot}_${o.to_slot}`] = o.opinion || '';
    });

    // Hidratar URLs firmadas para retratos y fotos
    await Promise.all([
      ...(kindredRes.data || []).map(async (k) => {
        if (k.slot_index >= 1 && k.slot_index <= window.SheetSchema.TOTAL_KINDRED) {
          const signed = k.portrait_path ? await getSignedUrl(k.portrait_path) : null;
          sheet.kindred[k.slot_index - 1] = {
            slot_index: k.slot_index,
            name: k.name || '',
            nickname: k.nickname || '',
            generation: k.generation || '',
            clan: k.clan || '',
            title: k.title || '',
            player: k.player || '',
            portrait_path: k.portrait_path || null,
            portrait_url: signed || k.portrait_url || null,
          };
        }
      }),
      ...(photosRes.data || []).map(async (p) => {
        if (p.slot_index >= 1 && p.slot_index <= window.SheetSchema.TOTAL_DOMAIN_PHOTOS) {
          const signed = p.storage_path ? await getSignedUrl(p.storage_path) : null;
          sheet.domain_photos[p.slot_index - 1] = {
            slot_index: p.slot_index,
            storage_path: p.storage_path || null,
            image_url: signed || p.image_url || null,
            caption: p.caption || '',
          };
        }
      }),
    ]);

    if (notesRes.data) {
      sheet.notes = {
        content: notesRes.data.content || '',
        advantages_details: notesRes.data.advantages_details || '',
        flaws_details: notesRes.data.flaws_details || '',
      };
    }

    return sheet;
  }

  async function saveCoterieFull(sheet, userId) {
    if (!client || !userId) throw new Error('Debes iniciar sesión en Supabase para guardar.');
    const s = window.SheetSchema.normalizeCoterie(sheet);
    const coterieId = s.id;

    // 1. Tabla principal coteries (si ya existe, actualizar sin alterar owner_id técnico)
    const { data: existingCot, error: existErr } = await client
      .from('coteries')
      .select('id, owner_id')
      .eq('id', coterieId)
      .maybeSingle();
    if (existErr) throw existErr;

    if (existingCot) {
      const { error: updErr } = await client
        .from('coteries')
        .update({
          name: s.coterie.name,
          coterie_type: s.coterie.coterie_type,
          objectives: s.coterie.objectives,
          other_traits: s.coterie.other_traits,
        })
        .eq('id', coterieId);
      if (updErr) throw updErr;
      s.owner_id = existingCot.owner_id;
    } else {
      const { error: insErr } = await client
        .from('coteries')
        .insert({
          id: coterieId,
          owner_id: userId,
          name: s.coterie.name,
          coterie_type: s.coterie.coterie_type,
          objectives: s.coterie.objectives,
          other_traits: s.coterie.other_traits,
        });
      if (insErr) throw insErr;
      s.owner_id = userId;
    }

    // 2. Tablas hijas en paralelo
    const domainsPayload = window.SheetSchema.DOMAIN_TYPES.map((t) => ({
      coterie_id: coterieId,
      domain_type: t,
      level: window.SheetSchema.clampLevel(s.domains[t].level),
      description: s.domains[t].description,
    }));

    const advPayload = s.advantages.map((a) => ({
      coterie_id: coterieId,
      slot_index: a.slot_index,
      name: a.name,
      level: window.SheetSchema.clampLevel(a.level),
      details: a.details,
    }));

    const flawsPayload = s.flaws.map((f) => ({
      coterie_id: coterieId,
      slot_index: f.slot_index,
      name: f.name,
      level: window.SheetSchema.clampLevel(f.level),
      details: f.details,
    }));

    const bgPayload = s.backgrounds.map((b) => ({
      coterie_id: coterieId,
      slot_index: b.slot_index,
      name: b.name,
      level: window.SheetSchema.clampLevel(b.level),
      details: b.details,
    }));

    const kindredPayload = s.kindred.map((k) => ({
      coterie_id: coterieId,
      slot_index: k.slot_index,
      name: k.name,
      nickname: k.nickname,
      generation: k.generation,
      clan: k.clan,
      title: k.title,
      player: k.player,
      portrait_path: k.portrait_path && !k.portrait_path.startsWith('idb::') ? k.portrait_path : null,
      portrait_url: null, // URL se firma dinámicamente
    }));

    const opinionsPayload = [];
    for (let from = 1; from <= window.SheetSchema.TOTAL_KINDRED; from++) {
      for (let to = 1; to <= window.SheetSchema.TOTAL_KINDRED; to++) {
        if (from !== to) {
          opinionsPayload.push({
            coterie_id: coterieId,
            from_slot: from,
            to_slot: to,
            opinion: s.kindred_opinions[`${from}_${to}`] || '',
          });
        }
      }
    }

    const photosPayload = s.domain_photos.map((p) => ({
      coterie_id: coterieId,
      slot_index: p.slot_index,
      storage_path: p.storage_path && !p.storage_path.startsWith('idb::') ? p.storage_path : null,
      image_url: null, // URL se firma dinámicamente
      caption: p.caption,
    }));

    const notesPayload = {
      coterie_id: coterieId,
      content: s.notes.content,
      advantages_details: s.notes.advantages_details,
      flaws_details: s.notes.flaws_details,
    };

    const results = await Promise.all([
      client.from('domains').upsert(domainsPayload, { onConflict: 'coterie_id,domain_type' }),
      client.from('advantages').upsert(advPayload, { onConflict: 'coterie_id,slot_index' }),
      client.from('flaws').upsert(flawsPayload, { onConflict: 'coterie_id,slot_index' }),
      client.from('backgrounds').upsert(bgPayload, { onConflict: 'coterie_id,slot_index' }),
      client.from('kindred').upsert(kindredPayload, { onConflict: 'coterie_id,slot_index' }),
      client.from('kindred_opinions').upsert(opinionsPayload, { onConflict: 'coterie_id,from_slot,to_slot' }),
      client.from('domain_photos').upsert(photosPayload, { onConflict: 'coterie_id,slot_index' }),
      client.from('notes').upsert(notesPayload, { onConflict: 'coterie_id' }),
    ]);

    const firstError = results.find((r) => r.error)?.error;
    if (firstError) throw firstError;

    s.updated_at = new Date().toISOString();
    return s;
  }

  async function checkHealth() {
    if (!client) return { ok: false, error: 'Cliente de Supabase no inicializado.' };
    try {
      const { error } = await client.from('coteries').select('id').limit(1);
      if (error) {
        return { ok: false, error: error.message || 'No se pudo consultar la base de datos.' };
      }
      return { ok: true, error: null };
    } catch (err) {
      return { ok: false, error: err?.message || 'Error de red o proyecto pausado.' };
    }
  }

  async function getCoterieMetaRemote(coterieId) {
    if (!client) return null;
    const { data, error } = await client
      .from('coteries')
      .select('id, owner_id, updated_at')
      .eq('id', coterieId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async function updateMediaPathInDb(coterieId, kind, slotIndex, storagePath) {
    if (!client) throw new Error('Supabase no está configurado.');
    if (kind === 'domain') {
      const { error } = await client
        .from('domain_photos')
        .upsert(
          { coterie_id: coterieId, slot_index: slotIndex, storage_path: storagePath, image_url: null },
          { onConflict: 'coterie_id,slot_index' }
        );
      if (error) throw error;
    } else {
      const { error } = await client
        .from('kindred')
        .upsert(
          { coterie_id: coterieId, slot_index: slotIndex, portrait_path: storagePath, portrait_url: null },
          { onConflict: 'coterie_id,slot_index' }
        );
      if (error) throw error;
    }
  }

  async function deleteCoterie(coterieId) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { error } = await client.from('coteries').delete().eq('id', coterieId);
    if (error) throw error;
  }

  /* --------------------------------------------------------------------------
     Integrantes e invitaciones colaborativas (RPCs atómicos)
     -------------------------------------------------------------------------- */
  async function listCoterieMembers(coterieId) {
    if (!client) return [];
    const { data, error } = await client.rpc('list_coterie_members', {
      p_coterie_id: coterieId,
    });
    if (error) throw error;
    return data || [];
  }

  async function listCoterieInvitations(coterieId) {
    if (!client) return [];
    const { data, error } = await client.rpc('list_coterie_invitations', {
      p_coterie_id: coterieId,
    });
    if (error) throw error;
    return data || [];
  }

  async function createCoterieInvitation(coterieId, expiresDays = 7) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.rpc('create_coterie_invitation', {
      p_coterie_id: coterieId,
      p_expires_days: expiresDays,
    });
    if (error) throw error;
    return data;
  }

  async function revokeCoterieInvitation(invitationId) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { error } = await client.rpc('revoke_coterie_invitation', {
      p_invitation_id: invitationId,
    });
    if (error) throw error;
    return true;
  }

  async function previewCoterieInvitation(rawToken) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.rpc('preview_coterie_invitation', {
      p_token: rawToken,
    });
    if (error) throw error;
    return data;
  }

  async function acceptCoterieInvitation(rawToken) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { data, error } = await client.rpc('accept_coterie_invitation', {
      p_token: rawToken,
    });
    if (error) throw error;
    return data;
  }

  async function leaveCoterie(coterieId) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { error } = await client.rpc('leave_coterie', {
      p_coterie_id: coterieId,
    });
    if (error) throw error;
    return true;
  }

  async function removeCoterieMember(coterieId, targetUserId) {
    if (!client) throw new Error('Supabase no está configurado.');
    const { error } = await client.rpc('remove_coterie_member', {
      p_coterie_id: coterieId,
      p_user_id: targetUserId,
    });
    if (error) throw error;
    return true;
  }

  /* --------------------------------------------------------------------------
     Supabase Realtime
     -------------------------------------------------------------------------- */
  function unsubscribeRealtime() {
    if (realtimeChannel && client) {
      client.removeChannel(realtimeChannel);
    }
    realtimeChannel = null;
  }

  function subscribeToCoterie(coterieId, onRemoteChange) {
    unsubscribeRealtime();
    if (!client || !coterieId) return;

    const childTables = [
      'domains',
      'advantages',
      'flaws',
      'backgrounds',
      'kindred',
      'kindred_opinions',
      'domain_photos',
      'notes',
      'coterie_members',
      'coterie_invitations',
    ];

    const channel = client.channel(`coterie-sync-${coterieId}`);

    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'coteries', filter: `id=eq.${coterieId}` },
      (payload) => onRemoteChange('coteries', payload)
    );

    childTables.forEach((table) => {
      channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter: `coterie_id=eq.${coterieId}` },
        (payload) => onRemoteChange(table, payload)
      );
    });

    realtimeChannel = channel.subscribe();
  }

  window.SupabaseService = {
    initClient,
    getClient,
    isConfigured,
    getSession,
    signUp,
    signIn,
    signOut,
    resetPassword,
    onAuthStateChange,
    uploadImage,
    removeStorageObject,
    copyStorageObject,
    getSignedUrl,
    listCoteries,
    getCoterieFull,
    getCoterieMetaRemote,
    saveCoterieFull,
    updateMediaPathInDb,
    checkHealth,
    deleteCoterie,
    listCoterieMembers,
    listCoterieInvitations,
    createCoterieInvitation,
    revokeCoterieInvitation,
    previewCoterieInvitation,
    acceptCoterieInvitation,
    leaveCoterie,
    removeCoterieMember,
    subscribeToCoterie,
    unsubscribeRealtime,
  };
})();
