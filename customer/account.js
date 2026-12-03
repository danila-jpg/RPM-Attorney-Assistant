const subscriptionPlans = import("/subscription-plans.js");

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("ru-RU");
}

async function loadAccount() {
  const status = document.getElementById("status");
  const message = document.getElementById("message");

  try {
    const response = await fetch("/api/customer/me", {
      credentials: "same-origin"
    });

    const data = await response.json();

    if (response.status === 401) {
      location.replace("/app/");
      return;
    }

    if (!response.ok || !data.success) {
      status.textContent = "Лицензия недействительна";
      status.style.background = "var(--danger-bg)";
      status.style.color = "var(--danger)";
      message.textContent = data.error || "Не удалось загрузить аккаунт.";
      return;
    }

    const user = data.user;

    const isAdmin = user.role === "admin";
    const licenseActive = user.has_license === true;

    document.getElementById("username").textContent = user.username;
    document.getElementById("nickname").textContent = user.rp_nickname;

    document.getElementById("plan").textContent = isAdmin
      ? "Бессрочный доступ (администратор)"
      : (await subscriptionPlans).planDuration(user.duration_days, user.plan_code);

    document.getElementById("starts").textContent = isAdmin
      ? "—"
      : formatDate(user.starts_at);

    document.getElementById("expires").textContent = isAdmin
      ? "Бессрочно"
      : formatDate(user.expires_at);

    document.getElementById("licenseStatus").textContent = isAdmin
      ? "Бессрочная (администратор)"
      : (licenseActive ? "Активна" : "Истекла / отсутствует");

    status.textContent = isAdmin
      ? "Администратор: доступ без срока действия"
      : (licenseActive ? "Лицензия активна" : "Лицензия не активна");

    if (!licenseActive && !isAdmin) {
      status.style.background = "var(--danger-bg)";
      status.style.color = "var(--danger)";
    }

    document.getElementById("renewalSection").hidden = isAdmin;
    if (!isAdmin) {
      const catalog = document.getElementById("renewalPlans");
      const { mountPlanCards } = await subscriptionPlans;
      mountPlanCards(catalog, { select: true, expiresAt: licenseActive ? user.expires_at : null })
        .then(() => { document.getElementById("renewalButton").disabled = !catalog.querySelector("input"); })
        .catch(error => { catalog.textContent = error.message; });
    }
    document.getElementById("supportSection").hidden =
      !(licenseActive || isAdmin);
    document.getElementById("assistantLink").hidden = !(licenseActive || isAdmin);
  } catch (error) {
    status.textContent = "Ошибка соединения";
    message.textContent = "Не удалось связаться с сервером.";
  }
}

async function loadDevices() {
  const container = document.getElementById("devices");

  try {
    const response = await fetch("/api/customer/devices", {
      credentials: "same-origin"
    });

    const data = await response.json();

    if (response.status === 401) {
      location.replace("/app/");
      return;
    }

    if (!response.ok || !data.success) {
      container.textContent = "Не удалось загрузить устройства.";
      return;
    }

    container.replaceChildren();

    document.getElementById("overviewDevices").textContent = String(data.devices?.length || 0);
    if (!data.devices || data.devices.length === 0) {
      container.textContent = "Зарегистрированных устройств нет.";
      return;
    }

    for (const device of data.devices) {
      const card = document.createElement("div");
      card.className = "device";

      const top = document.createElement("div");
      top.className = "device-top";

      const name = document.createElement("div");
      name.className = "device-name";
      name.textContent = device.device_name || "Устройство";

      top.appendChild(name);

      if (device.current_device) {
        const current = document.createElement("span");
        current.className = "current";
        current.textContent = "Текущее устройство";
        top.appendChild(current);
      }

      const info = document.createElement("div");
      info.className = "device-info";
      info.textContent =
        "Добавлено: " + formatDate(device.created_at) +
        "\nПоследняя активность: " + formatDate(device.last_seen_at);

      card.appendChild(top);
      card.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "device-actions";

      const revokeButton = document.createElement("button");
      revokeButton.className = "danger";
      revokeButton.textContent = "Отключить";

      revokeButton.addEventListener("click", async () => {
        if (!confirm("Отключить это устройство?")) return;

        revokeButton.disabled = true;

        try {
          const deleteResponse = await fetch(
            "/api/customer/devices/" + encodeURIComponent(device.id),
            {
              method: "DELETE",
              credentials: "same-origin"
            }
          );

          const result = await deleteResponse.json();

          if (!deleteResponse.ok || !result.success) {
            document.getElementById("message").textContent =
              result.error || "Не удалось отключить устройство.";
            revokeButton.disabled = false;
            return;
          }

          document.getElementById("message").textContent =
            "Устройство отключено.";
          await loadDevices();
        } catch {
          document.getElementById("message").textContent =
            "Ошибка соединения при отключении устройства.";
          revokeButton.disabled = false;
        }
      });

      actions.appendChild(revokeButton);
      card.appendChild(actions);
      container.appendChild(card);
    }
  } catch {
    container.textContent = "Ошибка соединения при загрузке устройств.";
  }
}

/* CUSTOMER SUPPORT LOGIC */

let activeSupportTicketId = null;

const supportStatusNames = {
  open: "Открыто",
  waiting_customer: "Ожидает ответа покупателя",
  closed: "Закрыто"
};

function supportDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleString("ru-RU");
}

function supportShowMessage(text, isError = false) {
  const element = document.getElementById("supportMessage");
  element.textContent = text;
  element.style.color = isError ? "var(--danger)" : "var(--success)";
}

async function supportRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    location.replace("/app/");
    throw new Error("Необходима повторная авторизация.");
  }

  if (!response.ok || !data.success) {
    throw new Error(data.error || "Ошибка сервера: " + response.status);
  }

  return data;
}

let activeCustomerCaseId = null;

function showCustomerCaseMessage(text, isError = false) {
  const element = document.getElementById("customerCaseMessage");
  element.textContent = text;
  element.style.color = isError ? "var(--danger)" : "var(--success)";
}

function resetCustomerCaseForm() {
  activeCustomerCaseId = null;
  document.getElementById("customerCaseForm").reset();
  document.getElementById("customerCaseSaveButton").textContent = "Сохранить дело";
  showCustomerCaseMessage("Создание нового дела.");
}

async function loadCustomerCases() {
  const container = document.getElementById("customerCases");

  try {
    const data = await supportRequest("/api/customer/cases");
    container.replaceChildren();

    if (!data.cases || data.cases.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Сохранённых дел пока нет.";
      container.appendChild(empty);
      return;
    }

    for (const item of data.cases) {
      const card = document.createElement("div");
      card.className = "case-card";

      const title = document.createElement("div");
      title.className = "case-card-title";
      title.textContent = item.title || "Без названия";

      const meta = document.createElement("div");
      meta.className = "case-card-meta";
      meta.textContent = "Изменено: " + formatDate(item.updatedAt);

      const actions = document.createElement("div");
      actions.className = "case-actions";

      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "secondary";
      openButton.textContent = "Открыть";
      openButton.addEventListener("click", () => {
        const caseData = item.data || {};
        activeCustomerCaseId = String(item.id);
        document.getElementById("customerCaseTitle").value = item.title || "";
        document.getElementById("customerCaseDescription").value = caseData.description || "";
        document.getElementById("customerCaseEvidence").value = caseData.evidence || "";
        document.getElementById("customerCaseSaveButton").textContent = "Обновить дело";
        showCustomerCaseMessage("Открыто дело для редактирования.");
        document.getElementById("customerCaseForm").scrollIntoView({ behavior: "smooth", block: "center" });
      });

      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "danger";
      deleteButton.textContent = "Удалить";
      deleteButton.addEventListener("click", () => deleteCustomerCase(item.id));

      actions.append(openButton, deleteButton);
      card.append(title, meta, actions);
      container.appendChild(card);
    }
  } catch (error) {
    container.textContent = error.message;
  }
}

async function loadCustomerCaseBackups() {
  const container = document.getElementById("customerCaseBackups");

  try {
    const data = await supportRequest("/api/customer/case-backups");
    container.replaceChildren();

    if (!data.backups || data.backups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Резервных копий пока нет. Они создаются автоматически при изменении дел.";
      container.appendChild(empty);
      return;
    }

    for (const backup of data.backups) {
      const card = document.createElement("div");
      card.className = "case-card";

      const title = document.createElement("div");
      title.className = "case-card-title";
      title.textContent = "Резервная копия №" + backup.filename;

      const meta = document.createElement("div");
      meta.className = "case-card-meta";
      meta.textContent =
        "Создана: " + formatDate(backup.createdAt) +
        " · Размер: " + (Number(backup.size || 0) / 1024).toFixed(1) + " КБ";

      const restoreButton = document.createElement("button");
      restoreButton.type = "button";
      restoreButton.className = "secondary";
      restoreButton.textContent = "Восстановить";
      restoreButton.addEventListener("click", () => restoreCustomerCaseBackup(backup.filename));

      const actions = document.createElement("div");
      actions.className = "case-actions";
      actions.appendChild(restoreButton);
      card.append(title, meta, actions);
      container.appendChild(card);
    }
  } catch (error) {
    container.textContent = error.message;
  }
}

async function deleteCustomerCase(caseId) {
  if (!confirm("Удалить это дело? Перед удалением будет создана резервная копия.")) return;

  try {
    await supportRequest(
      "/api/customer/cases/" + encodeURIComponent(caseId),
      { method: "DELETE" }
    );
    if (String(activeCustomerCaseId) === String(caseId)) {
      resetCustomerCaseForm();
    }
    showCustomerCaseMessage("Дело удалено. Резервная копия создана.");
    await loadCustomerCases();
    await loadCustomerCaseBackups();
  } catch (error) {
    showCustomerCaseMessage(error.message, true);
  }
}

async function restoreCustomerCaseBackup(filename) {
  if (!confirm("Восстановить резервную копию №" + filename + "? Текущие дела будут заменены. Перед этим сервер сохранит их отдельную копию.")) {
    return;
  }

  try {
    const result = await supportRequest("/api/customer/case-backups/restore", {
      method: "POST",
      body: JSON.stringify({ filename })
    });
    resetCustomerCaseForm();
    showCustomerCaseMessage("Восстановление завершено. Дел восстановлено: " + result.restored);
    await loadCustomerCases();
    await loadCustomerCaseBackups();
  } catch (error) {
    showCustomerCaseMessage(error.message, true);
  }
}

document.getElementById("customerCaseForm").addEventListener("submit", async (event) => {
  event.preventDefault();

  const button = document.getElementById("customerCaseSaveButton");
  const title = document.getElementById("customerCaseTitle").value.trim();
  const description = document.getElementById("customerCaseDescription").value.trim();
  const evidence = document.getElementById("customerCaseEvidence").value.trim();

  if (!title || !description) {
    showCustomerCaseMessage("Заполни название и описание дела.", true);
    return;
  }

  button.disabled = true;

  try {
    await supportRequest("/api/customer/cases", {
      method: "POST",
      body: JSON.stringify({
        id: activeCustomerCaseId,
        title,
        data: { description, evidence }
      })
    });

    resetCustomerCaseForm();
    showCustomerCaseMessage("Дело сохранено.");
    await loadCustomerCases();
    await loadCustomerCaseBackups();
  } catch (error) {
    showCustomerCaseMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("customerCaseNewButton").addEventListener(
  "click",
  resetCustomerCaseForm
);

async function loadSupportTickets() {
  const container = document.getElementById("supportTickets");

  try {
    const data = await supportRequest("/api/customer/support/tickets");

    container.replaceChildren();

    if (!data.tickets || data.tickets.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "У тебя пока нет обращений.";
      container.appendChild(empty);
      return;
    }

    for (const ticket of data.tickets) {
      const card = document.createElement("div");
      card.className = "support-ticket";

      const top = document.createElement("div");
      top.className = "support-ticket-top";

      const title = document.createElement("div");
      title.className = "support-ticket-title";
      title.textContent = ticket.subject;

      const status = document.createElement("span");
      status.className = "support-ticket-status";
      status.textContent = supportStatusNames[ticket.status] || ticket.status;

      top.appendChild(title);
      top.appendChild(status);

      const meta = document.createElement("div");
      meta.className = "support-ticket-meta";
      meta.textContent =
        "Обращение №" + ticket.id +
        " · Обновлено: " + supportDate(ticket.last_message_at);

      const actions = document.createElement("div");
      actions.className = "support-ticket-actions";

      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.textContent =
        "Открыть переписку" +
        (Number(ticket.unread_count) > 0
          ? " (" + ticket.unread_count + " новых)"
          : "");

      openButton.addEventListener("click", () => {
        openSupportTicket(ticket.id, ticket.subject);
      });

      actions.appendChild(openButton);

      card.appendChild(top);
      card.appendChild(meta);
      card.appendChild(actions);

      container.appendChild(card);
    }
  } catch (error) {
    container.textContent = error.message;
  }
}

async function openSupportTicket(ticketId, subject) {
  activeSupportTicketId = String(ticketId);

  document.getElementById("supportConversationPanel").hidden = false;
  document.getElementById("supportConversationTitle").textContent =
    "Переписка: " + subject;

  await loadSupportMessages(false);
  await loadSupportTickets();
}

async function loadSupportMessages(silent = false) {
  if (!activeSupportTicketId) return;

  const container = document.getElementById("supportConversation");

  try {
    const data = await supportRequest(
      "/api/customer/support/tickets/" +
      encodeURIComponent(activeSupportTicketId) +
      "/messages"
    );

    const isClosed = data.ticket?.status === "closed";
    document.getElementById("supportReplyForm").hidden = isClosed;
    document.getElementById("supportClosedNotice").hidden = !isClosed;
    document.getElementById("supportDeleteButton").hidden = !isClosed;

    container.replaceChildren();

    if (!data.messages || data.messages.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Сообщений пока нет.";
      container.appendChild(empty);
    }

    for (const message of data.messages || []) {
      const card = document.createElement("div");
      card.className =
        "support-chat-message" +
        (message.sender_type === "admin" ? " admin" : "");

      const sender = document.createElement("div");
      sender.className = "support-chat-sender";
      sender.textContent =
        message.sender_label ||
        (message.sender_type === "admin" ? "Администрация" : "Ты");

      const content = document.createElement("div");
      content.textContent = message.message;

      const date = document.createElement("div");
      date.className = "support-chat-date";
      date.textContent = supportDate(message.created_at);

      card.appendChild(sender);
      card.appendChild(content);
      card.appendChild(date);

      container.appendChild(card);
    }

    if (!silent) {
      supportShowMessage("Переписка загружена.");
    }
  } catch (error) {
    if (!silent) supportShowMessage(error.message, true);
  }
}

document.getElementById("supportDeleteButton").addEventListener(
  "click",
  async () => {
    if (!activeSupportTicketId) return;

    if (!confirm("Удалить закрытое обращение вместе со всей перепиской? Это действие нельзя отменить.")) {
      return;
    }

    const button = document.getElementById("supportDeleteButton");
    button.disabled = true;

    try {
      await supportRequest(
        "/api/customer/support/tickets/" +
        encodeURIComponent(activeSupportTicketId),
        { method: "DELETE" }
      );

      activeSupportTicketId = null;
      document.getElementById("supportConversationPanel").hidden = true;

      supportShowMessage("Обращение и вся переписка удалены.");
      await loadSupportTickets();
    } catch (error) {
      supportShowMessage(error.message, true);
    } finally {
      button.disabled = false;
    }
  }
);

document.getElementById("supportCreateForm").addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    const button = document.getElementById("supportCreateButton");
    const subject = document.getElementById("supportSubject").value.trim();
    const message = document.getElementById("supportFirstMessage").value.trim();

    if (subject.length < 3 || !message) {
      supportShowMessage("Заполни тему и сообщение.", true);
      return;
    }

    button.disabled = true;

    try {
      const data = await supportRequest(
        "/api/customer/support/tickets",
        {
          method: "POST",
          body: JSON.stringify({ subject, message })
        }
      );

      document.getElementById("supportCreateForm").reset();
      supportShowMessage("Обращение успешно создано.");

      await loadSupportTickets();

      if (data.ticket) {
        await openSupportTicket(data.ticket.id, data.ticket.subject);
      }
    } catch (error) {
      supportShowMessage(error.message, true);
    } finally {
      button.disabled = false;
    }
  }
);

document.getElementById("supportReplyForm").addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    if (!activeSupportTicketId) {
      supportShowMessage("Сначала открой обращение.", true);
      return;
    }

    const button = document.getElementById("supportReplyButton");
    const message = document.getElementById("supportReplyText").value.trim();

    if (!message) {
      supportShowMessage("Напиши сообщение.", true);
      return;
    }

    button.disabled = true;

    try {
      await supportRequest(
        "/api/customer/support/tickets/" +
        encodeURIComponent(activeSupportTicketId) +
        "/messages",
        {
          method: "POST",
          body: JSON.stringify({ message })
        }
      );

      document.getElementById("supportReplyForm").reset();
      supportShowMessage("Сообщение отправлено.");

      await loadSupportMessages();
      await loadSupportTickets();
    } catch (error) {
      supportShowMessage(error.message, true);
    } finally {
      button.disabled = false;
    }
  }
);

setInterval(() => {
  loadSupportTickets();

  if (activeSupportTicketId) {
    loadSupportMessages(true);
  }
}, 10000);

const linkedSupportTicket = new URLSearchParams(location.search).get("ticket");
if (/^[1-9]\d{0,18}$/u.test(linkedSupportTicket || "")) {
  openSupportTicket(linkedSupportTicket,"обращение №"+linkedSupportTicket);
} else loadSupportTickets();

/* END CUSTOMER SUPPORT LOGIC */

document.getElementById("logout").addEventListener("click", async () => {
  try {
    const response = await fetch("/api/customer/logout", {
      method: "POST",
      credentials: "same-origin"
    });

    if (response.ok) {
      location.replace("/app/");
    } else {
      document.getElementById("message").textContent =
        "Не удалось выйти из аккаунта.";
    }
  } catch {
    document.getElementById("message").textContent =
      "Ошибка соединения при выходе.";
  }
});

document.getElementById("renewalForm").addEventListener(
  "submit",
  async (event) => {
    event.preventDefault();

    const button = document.getElementById("renewalButton");
    const message = document.getElementById("renewalMessage");
    const planCode = new FormData(event.currentTarget).get("plan_code");
    if (!planCode) return;

    button.disabled = true;
    message.textContent = "Создание заказа...";

    try {
      const response = await fetch("/api/customer/renewal-orders", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ plan_code: planCode })
      });

      const data = await response.json().catch(() => ({}));

      if (response.status === 401) {
        location.replace("/app/");
        return;
      }

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Не удалось создать заказ.");
      }

      message.style.color = "var(--success)";
      message.textContent =
        "Заказ №" + data.order.id +
        " создан. Сумма: " +
        Number(data.order.amount).toLocaleString("ru-RU") +
        " RP. Ожидает подтверждения администрацией.";

    } catch (error) {
      message.style.color = "var(--danger)";
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
);

let profileAvatarData = null;
async function loadProfile() {
  try {
    const response = await fetch("/api/customer/profile", { credentials:"same-origin" });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || "Не удалось загрузить профиль.");
    const p = data.profile;
    document.getElementById("profileLogin").value = p.username || "";
    document.getElementById("profileName").value = p.display_name || "";
    document.getElementById("profileRpName").value = p.rp_nickname || "";
    profileAvatarData = p.avatar_data || null;
    document.getElementById("profileAvatar").src = profileAvatarData || "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" rx="40" fill="#292f40"/><circle cx="40" cy="30" r="14" fill="#8e79e8"/><path d="M14 76c2-18 12-27 26-27s24 9 26 27" fill="#8e79e8"/></svg>');
    document.getElementById("profileDisplayName").textContent = p.display_name || p.username;
    document.getElementById("profileUsername").textContent = "@" + p.username;
    const { mountAppearance } = await import("/appearance.js");
    mountAppearance(document.getElementById("appearanceSettings"), "/api/customer/profile", p);
  } catch (error) { document.getElementById("profileMessage").textContent = error.message; }
}
document.getElementById("profileAvatarFile").addEventListener("change", async event => {
  const file = event.target.files?.[0]; if (!file) return;
  if (file.size > 500 * 1024) { document.getElementById("profileMessage").textContent = "Файл больше 500 КБ."; event.target.value=""; return; }
  if (!['image/png','image/jpeg','image/webp'].includes(file.type)) { document.getElementById("profileMessage").textContent = "Поддерживаются PNG, JPG и WebP."; return; }
  const reader = new FileReader(); reader.onload = () => { profileAvatarData = String(reader.result); document.getElementById("profileAvatar").src = profileAvatarData; }; reader.readAsDataURL(file);
});
document.getElementById("removeAvatar").addEventListener("click", () => { profileAvatarData = null; document.getElementById("profileAvatar").src = ""; });
document.getElementById("profileForm").addEventListener("submit", async event => {
  event.preventDefault(); const message=document.getElementById("profileMessage");
  const body={username:document.getElementById("profileLogin").value,display_name:document.getElementById("profileName").value,rp_nickname:document.getElementById("profileRpName").value,avatar_data:profileAvatarData};
  try { const r=await fetch("/api/customer/profile",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}); const d=await r.json(); if(!r.ok||!d.success)throw new Error(d.error||"Не удалось сохранить."); message.textContent="Профиль сохранён."; document.getElementById("profileDisplayName").textContent=d.profile.display_name; document.getElementById("profileUsername").textContent="@"+d.profile.username; document.getElementById("username").textContent=d.profile.username; document.getElementById("nickname").textContent=d.profile.rp_nickname; } catch(e){message.textContent=e.message;}
});
document.getElementById("passwordForm").addEventListener("submit", async event => { event.preventDefault(); const msg=document.getElementById("passwordMessage"); try { const r=await fetch("/api/customer/password",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({current_password:document.getElementById("currentPassword").value,new_password:document.getElementById("newPassword").value})}); const d=await r.json(); if(!r.ok||!d.success)throw new Error(d.error||"Не удалось изменить пароль."); msg.textContent=d.message; event.target.reset(); } catch(e){msg.textContent=e.message;} });

loadAccount();
loadProfile();
loadDevices();
loadCustomerCases();
loadCustomerCaseBackups();
