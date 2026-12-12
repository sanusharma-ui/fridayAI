import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File } from "expo-file-system";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  BookUser,
  Cake,
  Check,
  Copy,
  Download,
  IndianRupee,
  MessageCircle,
  MessageSquareText,
  Pencil,
  PhoneCall,
  Plus,
  Search,
  Share2,
  StickyNote,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react-native";
import {
  deleteContactById,
  exportVaultBackup,
  getAllContacts,
  getAllMemories,
  importVaultBackup,
  modifyMemoryRecord,
  parseVaultBackupJson,
  saveMemoryRecord,
  updateContactDirect,
  upsertContact,
  type VaultBackupPayload,
} from "../services/contactsDb";
import {
  formatWhatsAppPhone,
  loadAllDeviceContacts,
  normalizeDigits,
} from "../services/deviceContacts";
import { colors, getAvatarPalette } from "../theme/colors";
import { useResponsive } from "../theme/responsive";
import type {
  ContactRecord,
  DeviceContactItem,
  MemoryCategory,
  MemoryDirection,
  MemoryRecord,
} from "../types";

interface ContactsModalProps {
  visible: boolean;
  onClose: () => void;
  onDataChanged?: () => void;
}

type TabMode = "contacts" | "ledger" | "memories";

export function ContactsModal({
  visible,
  onClose,
  onDataChanged,
}: ContactsModalProps) {
  const { horizontalPad, contentMaxWidth } = useResponsive();
  const insets = useSafeAreaInsets();

  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [tab, setTab] = useState<TabMode>("contacts");
  const [query, setQuery] = useState("");
  const [selectedContact, setSelectedContact] = useState<ContactRecord | null>(
    null
  );

  // Contact Form
  const [showContactForm, setShowContactForm] = useState(false);
  const [editingContact, setEditingContact] = useState<ContactRecord | null>(
    null
  );
  const [cName, setCName] = useState("");
  const [cPhone, setCPhone] = useState("");
  const [cRel, setCRel] = useState("");
  const [cBirthday, setCBirthday] = useState("");
  const [cNotes, setCNotes] = useState("");

  // Memory / Hisaab Form
  const [showMemoryForm, setShowMemoryForm] = useState(false);
  const [mCategory, setMCategory] = useState<MemoryCategory>("ledger");
  const [mLabel, setMLabel] = useState("");
  const [mDetail, setMDetail] = useState("");
  const [mAmount, setMAmount] = useState("");
  const [mDirection, setMDirection] = useState<MemoryDirection>("payable");
  const [mDate, setMDate] = useState("");

  // Device Phonebook Import Subview
  const [showPhonebookImport, setShowPhonebookImport] = useState(false);
  const [deviceContacts, setDeviceContacts] = useState<DeviceContactItem[]>([]);
  const [phonebookQuery, setPhonebookQuery] = useState("");
  const [loadingPhonebook, setLoadingPhonebook] = useState(false);

  // Vault Backup & Restore Subview
  const [showBackupView, setShowBackupView] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{
    fileName: string;
    payload: VaultBackupPayload;
  } | null>(null);
  const [backupStatus, setBackupStatus] = useState<{
    type: "idle" | "success" | "error";
    message: string;
  }>({ type: "idle", message: "" });

  const reloadData = useCallback(async () => {
    const [cList, mList] = await Promise.all([
      getAllContacts(),
      getAllMemories(true),
    ]);
    setContacts(cList);
    setMemories(mList);
    setSelectedContact((prev) =>
      prev ? cList.find((c) => c.id === prev.id) || null : null
    );
  }, []);

  useEffect(() => {
    if (visible) {
      void reloadData();
    } else {
      setShowContactForm(false);
      setShowMemoryForm(false);
      setShowPhonebookImport(false);
      setShowBackupView(false);
      setPendingRestore(null);
      setBackupStatus({ type: "idle", message: "" });
      setSelectedContact(null);
    }
  }, [visible, reloadData]);

  const pendingPayable = memories
    .filter((m) => m.status === "pending" && m.direction === "payable")
    .reduce((sum, m) => sum + (m.amount || 0), 0);

  const pendingReceivable = memories
    .filter((m) => m.status === "pending" && m.direction === "receivable")
    .reduce((sum, m) => sum + (m.amount || 0), 0);

  function openNewContactForm() {
    setEditingContact(null);
    setCName("");
    setCPhone("");
    setCRel("");
    setCBirthday("");
    setCNotes("");
    setShowContactForm(true);
  }

  function openEditContactForm(contact: ContactRecord) {
    setEditingContact(contact);
    setCName(contact.name);
    setCPhone(contact.phone);
    setCRel(contact.relationship);
    setCBirthday(contact.birthday);
    setCNotes(contact.notes);
    setShowContactForm(true);
  }

  async function handleSaveContact() {
    if (!cName.trim()) {
      Alert.alert("Name Required", "Contact ka naam likhna zaroori hai.");
      return;
    }
    if (editingContact) {
      await updateContactDirect({
        ...editingContact,
        name: cName.trim(),
        phone: cPhone.trim(),
        relationship: cRel.trim(),
        birthday: cBirthday.trim(),
        notes: cNotes.trim(),
      });
    } else {
      await upsertContact({
        name: cName.trim(),
        phone: cPhone.trim(),
        relationship: cRel.trim(),
        birthday: cBirthday.trim(),
        notes: cNotes.trim(),
      });
    }
    setShowContactForm(false);
    await reloadData();
    onDataChanged?.();
  }

  function confirmDeleteContact(contact: ContactRecord) {
    const runDelete = async () => {
      await deleteContactById(contact.id);
      setSelectedContact(null);
      await reloadData();
      onDataChanged?.();
    };
    if (Platform.OS === "web") {
      void runDelete();
      return;
    }
    Alert.alert(
      "Delete Contact",
      `Delete "${contact.name}" and all their saved info?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: () => void runDelete() },
      ]
    );
  }

  function openNewMemoryForm(defaultCat: MemoryCategory = "ledger") {
    setMCategory(defaultCat);
    setMLabel("");
    setMDetail("");
    setMAmount("");
    setMDirection("payable");
    setMDate("");
    setShowMemoryForm(true);
  }

  async function handleSaveMemory() {
    if (!mLabel.trim() && !mDetail.trim()) {
      Alert.alert("Detail Required", "Title ya detail zaroor likhein.");
      return;
    }
    const parsedAmt = mAmount.trim() ? Number(mAmount.trim()) : null;
    await saveMemoryRecord({
      contactId: selectedContact?.id,
      contactName: selectedContact?.name,
      category: mCategory,
      label: mLabel.trim() || mCategory,
      detail: mDetail.trim() || mLabel.trim(),
      amount: parsedAmt !== null && !Number.isNaN(parsedAmt) ? parsedAmt : null,
      direction:
        mCategory === "ledger" || mCategory === "bill" ? mDirection : "none",
      eventDate: mDate.trim(),
    });
    setShowMemoryForm(false);
    await reloadData();
    onDataChanged?.();
  }

  async function handleSettleMemory(memoryId: string) {
    await modifyMemoryRecord({ memoryId, action: "settle" });
    await reloadData();
    onDataChanged?.();
  }

  async function handleDeleteMemory(memoryId: string) {
    await modifyMemoryRecord({ memoryId, action: "delete" });
    await reloadData();
    onDataChanged?.();
  }

  function confirmCallContact(contact: ContactRecord) {
    if (!contact.phone.trim()) {
      Alert.alert("No Phone Number", "Is contact ka phone number save nahi hai.");
      return;
    }
    const digits = contact.phone.replace(/[^\d+]/g, "");
    if (Platform.OS === "web") {
      void Linking.openURL(`tel:${digits}`);
      return;
    }
    Alert.alert(
      "Confirm Phone Call",
      `Call ${contact.name} (${contact.phone})?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Call", onPress: () => void Linking.openURL(`tel:${digits}`) },
      ]
    );
  }

  function confirmSmsContact(contact: ContactRecord) {
    if (!contact.phone.trim()) {
      Alert.alert("No Phone Number", "Is contact ka phone number save nahi hai.");
      return;
    }
    const digits = contact.phone.replace(/[^\d+]/g, "");
    if (Platform.OS === "web") {
      void Linking.openURL(`sms:${digits}`);
      return;
    }
    Alert.alert(
      "Confirm SMS",
      `Open SMS app for ${contact.name} (${contact.phone})?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Open SMS", onPress: () => void Linking.openURL(`sms:${digits}`) },
      ]
    );
  }

  async function openWhatsAppContact(contact: ContactRecord) {
    if (!contact.phone.trim()) {
      Alert.alert("No Phone Number", "Is contact ka phone number save nahi hai.");
      return;
    }
    const waPhone = formatWhatsAppPhone(contact.phone);
    const nativeUrl = `whatsapp://send?phone=${waPhone}`;
    const webUrl = `https://wa.me/${waPhone}`;
    try {
      const canNative =
        Platform.OS !== "web" && (await Linking.canOpenURL(nativeUrl));
      await Linking.openURL(canNative ? nativeUrl : webUrl);
    } catch {
      void Linking.openURL(webUrl);
    }
  }

  async function handleOpenPhonebookImport() {
    if (Platform.OS === "web") {
      Alert.alert(
        "Mobile Only",
        "Phonebook sync Android aur iOS app me kaam karta hai."
      );
      return;
    }
    setShowPhonebookImport(true);
    setPhonebookQuery("");
    setLoadingPhonebook(true);
    try {
      const res = await loadAllDeviceContacts(true);
      if (res.permission !== "granted") {
        Alert.alert(
          "Permission Needed",
          "Phone contacts padhne ke liye Contacts permission allow karein."
        );
        setShowPhonebookImport(false);
        return;
      }
      setDeviceContacts(res.contacts.filter((c) => Boolean(c.primaryPhone)));
    } finally {
      setLoadingPhonebook(false);
    }
  }

  async function handleImportDeviceContact(dc: DeviceContactItem) {
    await upsertContact({
      name: dc.name,
      phone: dc.primaryPhone,
      birthday: dc.birthday,
      relationship: dc.company,
    });
    await reloadData();
    onDataChanged?.();
  }

  function makeBackupFilename(): string {
    const day = new Date().toISOString().slice(0, 10);
    return `friday-vault-backup-${day}.json`;
  }

  async function handleExportVaultToFile() {
    setBackupBusy(true);
    setBackupStatus({ type: "idle", message: "" });
    try {
      const payload = await exportVaultBackup();
      const jsonText = JSON.stringify(payload, null, 2);
      const fileName = makeBackupFilename();

      if (Platform.OS === "web") {
        const doc = (globalThis as unknown as {
          document?: {
            createElement: (tag: string) => {
              href: string;
              download: string;
              click: () => void;
            };
          };
        }).document;
        if (doc && typeof Blob !== "undefined" && typeof URL !== "undefined") {
          const blob = new Blob([jsonText], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const link = doc.createElement("a");
          link.href = url;
          link.download = fileName;
          link.click();
          URL.revokeObjectURL(url);
        }
        setBackupStatus({
          type: "success",
          message: `Exported ${payload.contacts.length} contacts & ${payload.memories.length} memories (${fileName}).`,
        });
        return;
      }

      const pickedDir = await Directory.pickDirectoryAsync();
      if (!pickedDir) return;
      const outFile = pickedDir.createFile(fileName, "application/json");
      await outFile.write(jsonText);
      setBackupStatus({
        type: "success",
        message: `Saved ${fileName} (${payload.contacts.length} contacts, ${payload.memories.length} hisaab/notes).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/cancel/i.test(msg)) {
        return;
      }
      setBackupStatus({
        type: "error",
        message: msg || "Could not export backup file.",
      });
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleShareVaultBackup(copyOnly = false) {
    setBackupBusy(true);
    setBackupStatus({ type: "idle", message: "" });
    try {
      const payload = await exportVaultBackup();
      const jsonText = JSON.stringify(payload, null, 2);
      if (copyOnly) {
        await Clipboard.setStringAsync(jsonText);
        setBackupStatus({
          type: "success",
          message: `Copied vault JSON (${payload.contacts.length} contacts, ${payload.memories.length} items) to clipboard.`,
        });
      } else {
        await Share.share({
          title: makeBackupFilename(),
          message: jsonText,
        });
      }
    } catch (err) {
      setBackupStatus({
        type: "error",
        message:
          err instanceof Error ? err.message : "Could not share vault backup.",
      });
    } finally {
      setBackupBusy(false);
    }
  }

  async function handlePickBackupFile() {
    setBackupBusy(true);
    setBackupStatus({ type: "idle", message: "" });
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "text/plain", "*/*"],
        multiple: false,
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      let rawText = "";
      if (Platform.OS === "web") {
        const res = await fetch(asset.uri);
        rawText = await res.text();
      } else {
        rawText = await new File(asset.uri).text();
      }

      const payload = parseVaultBackupJson(rawText);
      setPendingRestore({
        fileName: asset.name || "backup.json",
        payload,
      });
    } catch (err) {
      setPendingRestore(null);
      setBackupStatus({
        type: "error",
        message:
          err instanceof Error ? err.message : "Could not read backup file.",
      });
    } finally {
      setBackupBusy(false);
    }
  }

  async function executeVaultRestore(mode: "merge" | "replace") {
    if (!pendingRestore) return;
    setBackupBusy(true);
    setBackupStatus({ type: "idle", message: "" });
    try {
      const res = await importVaultBackup(pendingRestore.payload, mode);
      await reloadData();
      onDataChanged?.();
      setPendingRestore(null);
      setBackupStatus({
        type: "success",
        message:
          mode === "replace"
            ? `Vault replaced: restored ${res.contactsImported} contacts & ${res.memoriesImported} memories.`
            : `Backup merged: imported ${res.contactsImported} contacts & ${res.memoriesImported} memories.`,
      });
    } catch (err) {
      setBackupStatus({
        type: "error",
        message:
          err instanceof Error ? err.message : "Failed to restore backup.",
      });
    } finally {
      setBackupBusy(false);
    }
  }

  function confirmReplaceRestore() {
    if (!pendingRestore) return;
    if (Platform.OS === "web") {
      void executeVaultRestore("replace");
      return;
    }
    Alert.alert(
      "Replace Entire Vault?",
      `This will erase existing contacts & hisaab and restore ${pendingRestore.payload.contacts.length} contacts and ${pendingRestore.payload.memories.length} memories from "${pendingRestore.fileName}".`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Replace All",
          style: "destructive",
          onPress: () => void executeVaultRestore("replace"),
        },
      ]
    );
  }

  const qLower = query.trim().toLowerCase();
  const filteredContacts = contacts.filter((c) => {
    if (!qLower) return true;
    return `${c.name} ${c.phone} ${c.relationship} ${c.birthday} ${c.notes}`
      .toLowerCase()
      .includes(qLower);
  });

  const filteredMemories = memories.filter((m) => {
    if (tab === "ledger" && m.category !== "ledger" && m.category !== "bill") {
      return false;
    }
    if (!qLower) return true;
    return `${m.contactName} ${m.label} ${m.detail} ${m.eventDate}`
      .toLowerCase()
      .includes(qLower);
  });

  const contactMemories = selectedContact
    ? memories.filter((m) => m.contactId === selectedContact.id)
    : [];

  const responsiveContainerStyle = [
    { paddingHorizontal: horizontalPad },
    contentMaxWidth
      ? { maxWidth: contentMaxWidth, alignSelf: "center" as const, width: "100%" as const }
      : null,
  ];

  const openNewForTab = () =>
    tab === "contacts"
      ? openNewContactForm()
      : openNewMemoryForm("ledger");

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      statusBarTranslucent
      presentationStyle="overFullScreen"
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <Pressable
          accessibilityLabel="Close Contacts & Vault"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <SafeAreaView
          style={[styles.safeArea, { marginTop: insets.top + 8 }]}
          edges={["bottom"]}
        >
          <View style={styles.dragHandleWrap}>
            <View style={styles.dragHandle} />
          </View>
          {/* Header */}
          <View style={[styles.header, { paddingHorizontal: horizontalPad }]}>
            {selectedContact ||
            showContactForm ||
            showMemoryForm ||
            showPhonebookImport ||
            showBackupView ? (
              <Pressable
                accessibilityLabel="Go back"
                onPress={() => {
                  if (showBackupView) {
                    setShowBackupView(false);
                    setPendingRestore(null);
                    setBackupStatus({ type: "idle", message: "" });
                  } else if (showPhonebookImport) setShowPhonebookImport(false);
                  else if (showMemoryForm) setShowMemoryForm(false);
                  else if (showContactForm) setShowContactForm(false);
                  else setSelectedContact(null);
                }}
                style={styles.iconBtn}
              >
                <ArrowLeft size={20} color={colors.text} />
              </Pressable>
            ) : (
              <Pressable
                accessibilityLabel="Backup & Restore Vault"
                onPress={() => {
                  setBackupStatus({ type: "idle", message: "" });
                  setPendingRestore(null);
                  setShowBackupView(true);
                }}
                style={styles.iconBtn}
              >
                <Download size={18} color={colors.sky} />
              </Pressable>
            )}

            <View style={styles.headerCenter}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {showBackupView
                  ? "Vault Backup & Restore"
                  : showPhonebookImport
                  ? "Import from Phonebook"
                  : showContactForm
                  ? editingContact
                    ? "Edit Contact"
                    : "New Contact"
                  : showMemoryForm
                  ? "Add Note or Hisaab"
                  : selectedContact
                  ? selectedContact.name
                  : "Contacts & Vault"}
              </Text>
              <Text style={styles.headerSub}>Stored privately on your phone</Text>
            </View>

            <Pressable
              accessibilityLabel="Close Contacts & Vault"
              accessibilityRole="button"
              hitSlop={4}
              onPress={onClose}
              style={styles.iconBtn}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

        {/* SUBVIEW 1: CONTACT FORM */}
        {showContactForm ? (
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[styles.formScroll, ...responsiveContainerStyle]}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.fieldLabel}>Name *</Text>
            <TextInput
              value={cName}
              onChangeText={setCName}
              placeholder="Rahul, Mummy, Sharma ji…"
              placeholderTextColor={colors.subtle}
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Phone number</Text>
            <TextInput
              value={cPhone}
              onChangeText={setCPhone}
              placeholder="+91 9876543210"
              placeholderTextColor={colors.subtle}
              keyboardType="phone-pad"
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Relationship or tag</Text>
            <TextInput
              value={cRel}
              onChangeText={setCRel}
              placeholder="Mother, Friend, Landlord…"
              placeholderTextColor={colors.subtle}
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Birthday</Text>
            <TextInput
              value={cBirthday}
              onChangeText={setCBirthday}
              placeholder="14 May or 1998-05-14"
              placeholderTextColor={colors.subtle}
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Notes</Text>
            <TextInput
              value={cNotes}
              onChangeText={setCNotes}
              placeholder="Anything helpful to remember…"
              placeholderTextColor={colors.subtle}
              multiline
              style={[styles.input, styles.textArea]}
            />

            <Pressable onPress={handleSaveContact} style={styles.primaryBtn}>
              <Check size={17} color={colors.ctaText} />
              <Text style={styles.primaryBtnText}>Save Contact</Text>
            </Pressable>
          </ScrollView>
        ) : showMemoryForm ? (
          /* SUBVIEW 2: MEMORY / HISAAB FORM */
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[styles.formScroll, ...responsiveContainerStyle]}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.fieldLabel}>Type</Text>
            <View style={styles.pillRow}>
              {(
                [
                  { id: "ledger", label: "Hisaab / Money" },
                  { id: "bill", label: "Bill" },
                  { id: "birthday", label: "Birthday" },
                  { id: "note", label: "Note" },
                  { id: "custom", label: "Custom" },
                ] as const
              ).map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() => setMCategory(item.id)}
                  style={[
                    styles.catChip,
                    mCategory === item.id && styles.catChipActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.catChipText,
                      mCategory === item.id && styles.catChipTextActive,
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.fieldLabel}>Title *</Text>
            <TextInput
              value={mLabel}
              onChangeText={setMLabel}
              placeholder="Electricity Bill, Udhaar, UPI ID…"
              placeholderTextColor={colors.subtle}
              style={styles.input}
            />

            {(mCategory === "ledger" || mCategory === "bill") && (
              <>
                <Text style={styles.fieldLabel}>Amount (₹)</Text>
                <TextInput
                  value={mAmount}
                  onChangeText={setMAmount}
                  placeholder="500"
                  placeholderTextColor={colors.subtle}
                  keyboardType="numeric"
                  style={styles.input}
                />

                <Text style={styles.fieldLabel}>Who owes whom?</Text>
                <View style={styles.pillRow}>
                  <Pressable
                    onPress={() => setMDirection("payable")}
                    style={[
                      styles.catChip,
                      mDirection === "payable" && styles.catChipDanger,
                    ]}
                  >
                    <Text
                      style={[
                        styles.catChipText,
                        mDirection === "payable" && { color: colors.danger },
                      ]}
                    >
                      Mujhe Dene Hain
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setMDirection("receivable")}
                    style={[
                      styles.catChip,
                      mDirection === "receivable" && styles.catChipEmerald,
                    ]}
                  >
                    <Text
                      style={[
                        styles.catChipText,
                        mDirection === "receivable" && { color: colors.sage },
                      ]}
                    >
                      Mujhe Lene Hain
                    </Text>
                  </Pressable>
                </View>
              </>
            )}

            <Text style={styles.fieldLabel}>Date / Reminder (optional)</Text>
            <TextInput
              value={mDate}
              onChangeText={setMDate}
              placeholder="14 May, 5th of month…"
              placeholderTextColor={colors.subtle}
              style={styles.input}
            />

            <Text style={styles.fieldLabel}>Details *</Text>
            <TextInput
              value={mDetail}
              onChangeText={setMDetail}
              placeholder="Write full note…"
              placeholderTextColor={colors.subtle}
              multiline
              style={[styles.input, styles.textArea]}
            />

            <Pressable onPress={handleSaveMemory} style={styles.primaryBtn}>
              <Check size={17} color={colors.ctaText} />
              <Text style={styles.primaryBtnText}>Save Entry</Text>
            </Pressable>
          </ScrollView>
        ) : selectedContact ? (
          /* SUBVIEW 3: SINGLE CONTACT PROFILE */
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[styles.detailScroll, ...responsiveContainerStyle]}
          >
            {(() => {
              const pal = getAvatarPalette(selectedContact.name);
              return (
                <View style={styles.profileCard}>
                  <View style={styles.profileTop}>
                    <View
                      style={[
                        styles.avatarCircle,
                        { backgroundColor: pal.bg, borderColor: pal.border },
                      ]}
                    >
                      <Text style={[styles.avatarInitial, { color: pal.text }]}>
                        {selectedContact.name.charAt(0).toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.profileInfo}>
                      <Text style={styles.profileName}>
                        {selectedContact.name}
                      </Text>
                      {selectedContact.relationship ? (
                        <Text style={styles.profileRel}>
                          {selectedContact.relationship}
                        </Text>
                      ) : null}
                      <Text style={styles.profilePhone}>
                        {selectedContact.phone || "No phone number saved"}
                      </Text>
                    </View>
                  </View>

                  {selectedContact.birthday ? (
                    <View style={styles.metaRow}>
                      <Cake size={15} color={colors.warning} />
                      <Text style={styles.metaText}>
                        Birthday · {selectedContact.birthday}
                      </Text>
                    </View>
                  ) : null}

                  {selectedContact.notes ? (
                    <View style={styles.metaRow}>
                      <StickyNote size={15} color={colors.sky} />
                      <Text style={styles.metaText}>
                        {selectedContact.notes}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.profileActionRow}>
                    <Pressable
                      onPress={() => confirmCallContact(selectedContact)}
                      style={[styles.profileActionBtn, styles.callBtnTint]}
                    >
                      <PhoneCall size={14} color={colors.sage} />
                      <Text
                        style={[
                          styles.profileActionText,
                          { color: colors.sage },
                        ]}
                      >
                        Call
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => void openWhatsAppContact(selectedContact)}
                      style={[styles.profileActionBtn, styles.waBtnTint]}
                    >
                      <MessageCircle size={14} color="#25D366" />
                      <Text
                        style={[styles.profileActionText, { color: "#25D366" }]}
                      >
                        WA
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => confirmSmsContact(selectedContact)}
                      style={[styles.profileActionBtn, styles.smsBtnTint]}
                    >
                      <MessageSquareText size={14} color={colors.sky} />
                      <Text
                        style={[styles.profileActionText, { color: colors.sky }]}
                      >
                        SMS
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => openEditContactForm(selectedContact)}
                      style={styles.profileActionBtn}
                    >
                      <Pencil size={14} color={colors.textSecondary} />
                      <Text style={styles.profileActionText}>Edit</Text>
                    </Pressable>

                    <Pressable
                      onPress={() => confirmDeleteContact(selectedContact)}
                      style={styles.profileDeleteBtn}
                    >
                      <Trash2 size={15} color={colors.danger} />
                    </Pressable>
                  </View>
                </View>
              );
            })()}

            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionHeaderTitle}>
                Memories & Hisaab ({contactMemories.length})
              </Text>
              <Pressable
                onPress={() => openNewMemoryForm("ledger")}
                style={styles.smallAddBtn}
              >
                <Plus size={14} color={colors.ctaText} />
                <Text style={styles.smallAddBtnText}>Add Info</Text>
              </Pressable>
            </View>

            {contactMemories.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyText}>
                  No memories or balances for {selectedContact.name} yet. Tap
                  &quot;Add Info&quot; or just tell Friday in chat!
                </Text>
              </View>
            ) : (
              contactMemories.map((m) => (
                <MemoryItemCard
                  key={m.id}
                  memory={m}
                  hideContactName
                  onSettle={() => void handleSettleMemory(m.id)}
                  onDelete={() => void handleDeleteMemory(m.id)}
                />
              ))
            )}
          </ScrollView>
        ) : showBackupView ? (
          /* SUBVIEW 3C: VAULT BACKUP & RESTORE */
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[styles.formScroll, ...responsiveContainerStyle]}
          >
            <View style={styles.backupCard}>
              <Text style={styles.backupTitle}>Export Vault Backup</Text>
              <Text style={styles.backupSub}>
                Save all {contacts.length} contacts and {memories.length} hisaab/notes as a portable JSON file so you never lose data when switching phones.
              </Text>

              <Pressable
                disabled={backupBusy}
                onPress={() => void handleExportVaultToFile()}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { marginTop: 8 },
                  backupBusy && { opacity: 0.55 },
                  pressed && { opacity: 0.85 },
                ]}
              >
                {backupBusy ? (
                  <ActivityIndicator size="small" color={colors.ctaText} />
                ) : (
                  <Download size={16} color={colors.ctaText} />
                )}
                <Text style={styles.primaryBtnText}>
                  {Platform.OS === "web" ? "Download Backup JSON" : "Save Backup JSON File"}
                </Text>
              </Pressable>

              <View style={styles.backupActionRow}>
                <Pressable
                  disabled={backupBusy}
                  onPress={() => void handleShareVaultBackup(false)}
                  style={({ pressed }) => [
                    styles.backupSecondaryBtn,
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Share2 size={14} color={colors.sky} />
                  <Text style={styles.backupSecondaryText}>Share JSON</Text>
                </Pressable>

                <Pressable
                  disabled={backupBusy}
                  onPress={() => void handleShareVaultBackup(true)}
                  style={({ pressed }) => [
                    styles.backupSecondaryBtn,
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Copy size={14} color={colors.textSecondary} />
                  <Text style={styles.backupSecondaryText}>Copy JSON</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.backupCard}>
              <Text style={styles.backupTitle}>Restore from Backup</Text>
              <Text style={styles.backupSub}>
                Pick a previously exported Friday Vault `.json` file to merge into or replace your current vault.
              </Text>

              <Pressable
                disabled={backupBusy}
                onPress={() => void handlePickBackupFile()}
                style={({ pressed }) => [
                  styles.backupPickBtn,
                  backupBusy && { opacity: 0.55 },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <Upload size={16} color={colors.sky} />
                <Text style={styles.backupPickBtnText}>Choose Backup .json File</Text>
              </Pressable>

              {pendingRestore ? (
                <View style={styles.restorePreviewCard}>
                  <Text style={styles.restorePreviewTitle} numberOfLines={1}>
                    {pendingRestore.fileName}
                  </Text>
                  <Text style={styles.restorePreviewMeta}>
                    {pendingRestore.payload.contacts.length} contacts ·{" "}
                    {pendingRestore.payload.memories.length} hisaab/notes
                  </Text>
                  <Text style={styles.restorePreviewDate}>
                    Exported:{" "}
                    {new Date(pendingRestore.payload.exportedAt).toLocaleString()}
                  </Text>

                  <View style={styles.backupActionRow}>
                    <Pressable
                      disabled={backupBusy}
                      onPress={() => void executeVaultRestore("merge")}
                      style={({ pressed }) => [
                        styles.restoreMergeBtn,
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Check size={14} color={colors.sage} />
                      <Text style={styles.restoreMergeText}>Merge</Text>
                    </Pressable>

                    <Pressable
                      disabled={backupBusy}
                      onPress={confirmReplaceRestore}
                      style={({ pressed }) => [
                        styles.restoreReplaceBtn,
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Trash2 size={14} color={colors.danger} />
                      <Text style={styles.restoreReplaceText}>Replace All</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>

            {backupStatus.message ? (
              <View
                style={[
                  styles.backupFeedback,
                  backupStatus.type === "success"
                    ? styles.backupFeedbackSuccess
                    : styles.backupFeedbackError,
                ]}
              >
                <Text
                  style={[
                    styles.backupFeedbackText,
                    {
                      color:
                        backupStatus.type === "success"
                          ? colors.sage
                          : colors.danger,
                    },
                  ]}
                >
                  {backupStatus.message}
                </Text>
              </View>
            ) : null}
          </ScrollView>
        ) : showPhonebookImport ? (
          /* SUBVIEW 3B: IMPORT FROM DEVICE PHONEBOOK */
          <View style={styles.flex}>
            <View style={responsiveContainerStyle}>
              <View style={[styles.searchBarRow, { marginTop: 14 }]}>
                <View style={styles.searchInputWrap}>
                  <Search size={15} color={colors.muted} />
                  <TextInput
                    value={phonebookQuery}
                    onChangeText={setPhonebookQuery}
                    placeholder="Search your phone contacts…"
                    placeholderTextColor={colors.subtle}
                    style={styles.searchInput}
                  />
                  {phonebookQuery ? (
                    <Pressable onPress={() => setPhonebookQuery("")}>
                      <X size={14} color={colors.muted} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            </View>

            {loadingPhonebook ? (
              <View style={styles.loadingWrap}>
                <ActivityIndicator size="small" color={colors.sky} />
                <Text style={styles.emptyText}>Reading phone contacts…</Text>
              </View>
            ) : (
              <ScrollView
                style={styles.flex}
                contentContainerStyle={[
                  styles.listScroll,
                  ...responsiveContainerStyle,
                ]}
                keyboardShouldPersistTaps="handled"
              >
                {(() => {
                  const pq = phonebookQuery.trim().toLowerCase();
                  const savedDigitsSet = new Set(
                    contacts
                      .map((c) => normalizeDigits(c.phone))
                      .filter(Boolean)
                  );
                  const savedNamesSet = new Set(
                    contacts.map((c) => c.name.trim().toLowerCase())
                  );
                  const list = deviceContacts
                    .filter((dc) => {
                      if (!pq) return true;
                      return `${dc.name} ${dc.primaryPhone} ${dc.company || ""}`
                        .toLowerCase()
                        .includes(pq);
                    })
                    .slice(0, 120);

                  if (list.length === 0) {
                    return (
                      <View style={styles.emptyCard}>
                        <Text style={styles.emptyTitle}>
                          No matching phone contacts
                        </Text>
                        <Text style={styles.emptyText}>
                          Try searching another name or phone number.
                        </Text>
                      </View>
                    );
                  }

                  return list.map((dc) => {
                    const pal = getAvatarPalette(dc.name);
                    const normPhone = normalizeDigits(dc.primaryPhone);
                    const alreadySaved =
                      (normPhone && savedDigitsSet.has(normPhone)) ||
                      savedNamesSet.has(dc.name.trim().toLowerCase());

                    return (
                      <View key={dc.deviceId} style={styles.contactCard}>
                        <View
                          style={[
                            styles.avatarSmall,
                            { backgroundColor: pal.bg, borderColor: pal.border },
                          ]}
                        >
                          <Text
                            style={[styles.avatarSmallText, { color: pal.text }]}
                          >
                            {dc.name.charAt(0).toUpperCase()}
                          </Text>
                        </View>
                        <View style={styles.contactCardBody}>
                          <Text style={styles.contactCardName} numberOfLines={1}>
                            {dc.name}
                          </Text>
                          <Text style={styles.contactCardSub} numberOfLines={1}>
                            {dc.primaryPhone}
                            {dc.company ? ` · ${dc.company}` : ""}
                          </Text>
                        </View>
                        {alreadySaved ? (
                          <View style={styles.importedBadge}>
                            <Check size={12} color={colors.sage} />
                            <Text style={styles.importedBadgeText}>Saved</Text>
                          </View>
                        ) : (
                          <Pressable
                            onPress={() => void handleImportDeviceContact(dc)}
                            style={styles.importBtn}
                          >
                            <Plus size={13} color={colors.sky} />
                            <Text style={styles.importBtnText}>Import</Text>
                          </Pressable>
                        )}
                      </View>
                    );
                  });
                })()}
              </ScrollView>
            )}
          </View>
        ) : (
          /* SUBVIEW 4: MAIN DASHBOARD */
          <View style={styles.flex}>
            <View style={responsiveContainerStyle}>
              {/* Money at a glance */}
              <View style={styles.summaryRow}>
                <Pressable
                  accessibilityLabel={`To pay ₹${pendingPayable.toLocaleString("en-IN")}`}
                  onPress={() => undefined}
                  style={({ pressed }) => [
                    styles.summaryBox,
                    styles.summaryDanger,
                    pressed && styles.summaryPressed,
                  ]}
                >
                  <View style={styles.summaryTopRow}>
                    <ArrowUpRight size={14} color={colors.danger} />
                    <Text style={[styles.summaryLabel, { color: colors.danger }]}>
                      To Pay
                    </Text>
                  </View>
                  <Text style={[styles.summaryValue, styles.tabularAmount, { color: colors.danger }]} numberOfLines={1}>
                    ₹{pendingPayable.toLocaleString("en-IN")}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityLabel={`To collect ₹${pendingReceivable.toLocaleString("en-IN")}`}
                  onPress={() => undefined}
                  style={({ pressed }) => [
                    styles.summaryBox,
                    styles.summaryEmerald,
                    pressed && styles.summaryPressed,
                  ]}
                >
                  <View style={styles.summaryTopRow}>
                    <ArrowDownLeft size={14} color={colors.sage} />
                    <Text style={[styles.summaryLabel, { color: colors.sage }]}>
                      To Collect
                    </Text>
                  </View>
                  <Text style={[styles.summaryValue, styles.tabularAmount, { color: colors.sage }]} numberOfLines={1}>
                    ₹{pendingReceivable.toLocaleString("en-IN")}
                  </Text>
                </Pressable>
              </View>
              <Text style={styles.peopleHint}>
                {contacts.length} {contacts.length === 1 ? "person" : "people"} in your vault
              </Text>

              {/* Search and import */}
              <View style={styles.searchBarRow}>
                <View style={styles.searchInputWrap}>
                  <Search size={15} color={colors.muted} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search people, bills, birthdays…"
                    placeholderTextColor={colors.subtle}
                    style={styles.searchInput}
                  />
                  {query ? (
                    <Pressable
                      accessibilityLabel="Clear search"
                      onPress={() => setQuery("")}
                      style={styles.searchIconButton}
                    >
                      <X size={14} color={colors.muted} />
                    </Pressable>
                  ) : null}
                  {tab === "contacts" && Platform.OS !== "web" ? (
                    <Pressable
                      accessibilityLabel="Import contacts from phonebook"
                      onPress={() => void handleOpenPhonebookImport()}
                      style={styles.searchIconButton}
                    >
                      <BookUser size={17} color={colors.textSecondary} />
                    </Pressable>
                  ) : null}
                </View>
              </View>

              {/* Segmented tabs */}
              <View style={styles.tabsSegment}>
                {(
                  [
                    { id: "contacts", label: `Contacts ${contacts.length}` },
                    { id: "ledger", label: "Hisaab" },
                    { id: "memories", label: `Notes ${memories.length}` },
                  ] as const
                ).map((t) => (
                  <Pressable
                    key={t.id}
                    onPress={() => setTab(t.id)}
                    style={[styles.tabBtn, tab === t.id && styles.tabBtnActive]}
                  >
                    <Text
                      style={[
                        styles.tabBtnText,
                        tab === t.id && styles.tabBtnTextActive,
                      ]}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <ScrollView
              style={styles.flex}
              contentContainerStyle={[
                styles.listScroll,
                ...responsiveContainerStyle,
              ]}
            >
              {tab === "contacts" ? (
                filteredContacts.length === 0 ? (
                  <EmptyState
                    icon={<Users size={27} color={colors.accent} />}
                    message="Abhi koi contact nahi. Apna pehla contact jodo."
                    hint="Friday se bolo: “Rahul ka number save kar lo.”"
                    actionLabel="Naya contact"
                    onAction={openNewForTab}
                  />
                ) : (
                  filteredContacts.map((c) => {
                    const pal = getAvatarPalette(c.name);
                    const cMems = memories.filter(
                      (m) => m.contactId === c.id && m.status !== "settled"
                    );
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => setSelectedContact(c)}
                        style={({ pressed }) => [
                          styles.contactCard,
                          pressed && styles.contactCardPressed,
                        ]}
                      >
                        <View
                          style={[
                            styles.avatarSmall,
                            { backgroundColor: pal.bg, borderColor: pal.border },
                          ]}
                        >
                          <Text
                            style={[styles.avatarSmallText, { color: pal.text }]}
                          >
                            {c.name.charAt(0).toUpperCase()}
                          </Text>
                        </View>
                        <View style={styles.contactCardBody}>
                          <Text style={styles.contactCardName} numberOfLines={1}>
                            {c.name}
                          </Text>
                          <Text style={styles.contactCardSub} numberOfLines={1} ellipsizeMode="tail">
                            {c.phone || "No phone"}
                          </Text>
                          <ContactBalances memories={cMems} />
                        </View>
                        <View style={styles.contactQuickActions}>
                          <Pressable
                            accessibilityLabel={`Call ${c.name}`}
                            accessibilityRole="button"
                            hitSlop={2}
                            onPress={() => confirmCallContact(c)}
                            style={({ pressed }) => [
                              styles.quickActionButton,
                              styles.callBtnTint,
                              pressed && styles.quickActionPressed,
                            ]}
                          >
                            <PhoneCall size={16} color={colors.sage} />
                          </Pressable>
                          <Pressable
                            accessibilityLabel={`WhatsApp ${c.name}`}
                            accessibilityRole="button"
                            hitSlop={2}
                            onPress={() => void openWhatsAppContact(c)}
                            style={({ pressed }) => [
                              styles.quickActionButton,
                              styles.waBtnTint,
                              pressed && styles.quickActionPressed,
                            ]}
                          >
                            <MessageCircle size={16} color="#25D366" />
                          </Pressable>
                        </View>
                      </Pressable>
                    );
                  })
                )
              ) : filteredMemories.length === 0 ? (
                <EmptyState
                  icon={
                    tab === "ledger" ? (
                      <IndianRupee size={27} color={colors.accent} />
                    ) : (
                      <StickyNote size={27} color={colors.accent} />
                    )
                  }
                  message={
                    tab === "ledger"
                      ? "Abhi koi hisaab nahi. Pehla add karo."
                      : "Abhi koi note nahi. Kuch yaad rakhna hai?"
                  }
                  hint={
                    tab === "ledger"
                      ? "Udhaar aur bills yahan ek jagah milenge."
                      : "Friday ko batao—woh yaad rakh lega."
                  }
                  actionLabel={tab === "ledger" ? "Hisaab jodo" : "Note jodo"}
                  onAction={openNewForTab}
                />
              ) : (
                filteredMemories.map((m) => (
                  <MemoryItemCard
                    key={m.id}
                    memory={m}
                    onSettle={() => void handleSettleMemory(m.id)}
                    onDelete={() => void handleDeleteMemory(m.id)}
                  />
                ))
              )}
              {tab === "contacts" && filteredContacts.length > 0 &&
              filteredContacts.length <= 3 ? (
                <View style={styles.tipCard}>
                  <View style={styles.tipIcon}>
                    <MessageCircle size={16} color={colors.accent} />
                  </View>
                  <Text style={styles.tipText}>
                    Tip: Friday se bolo “Rahul ko 500 udhaar diya” aur hisaab apne aap save ho jayega.
                  </Text>
                </View>
              ) : null}
            </ScrollView>
            <Pressable
              accessibilityLabel={tab === "contacts" ? "Add new contact" : "Add new item"}
              onPress={openNewForTab}
              style={({ pressed }) => [
                styles.fab,
                pressed && styles.fabPressed,
              ]}
            >
              <Plus size={24} color={colors.ctaText} />
            </Pressable>
          </View>
        )}
        </SafeAreaView>
      </View>
    </Modal>
  );
}

function EmptyState({
  icon,
  message,
  hint,
  actionLabel,
  onAction,
}: {
  icon: React.ReactNode;
  message: string;
  hint: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <View style={styles.emptyState}>
      <View style={styles.emptyIconCircle}>{icon}</View>
      <Text style={styles.emptyStateMessage}>{message}</Text>
      <Text style={styles.emptyStateHint}>{hint}</Text>
      <Pressable
        accessibilityRole="button"
        onPress={onAction}
        style={({ pressed }) => [
          styles.emptyStateButton,
          pressed && styles.fabPressed,
        ]}
      >
        <Plus size={17} color={colors.ctaText} />
        <Text style={styles.emptyStateButtonText}>{actionLabel}</Text>
      </Pressable>
    </View>
  );
}

function ContactBalances({ memories }: { memories: MemoryRecord[] }) {
  const payable = memories
    .filter(
      (memory) =>
        memory.status === "pending" &&
        memory.direction === "payable" &&
        (memory.category === "ledger" || memory.category === "bill")
    )
    .reduce((sum, memory) => sum + (memory.amount || 0), 0);
  const receivable = memories
    .filter(
      (memory) =>
        memory.status === "pending" &&
        memory.direction === "receivable" &&
        (memory.category === "ledger" || memory.category === "bill")
    )
    .reduce((sum, memory) => sum + (memory.amount || 0), 0);

  if (!payable && !receivable) return null;

  return (
    <View style={styles.balanceChips}>
      {payable > 0 ? (
        <Text style={[styles.balanceChip, styles.balancePay, styles.tabularAmount]}>
          ₹{payable.toLocaleString("en-IN")} dena hai
        </Text>
      ) : null}
      {receivable > 0 ? (
        <Text style={[styles.balanceChip, styles.balanceCollect, styles.tabularAmount]}>
          ₹{receivable.toLocaleString("en-IN")} lena hai
        </Text>
      ) : null}
    </View>
  );
}

function MemoryItemCard({
  memory,
  hideContactName,
  onSettle,
  onDelete,
}: {
  memory: MemoryRecord;
  hideContactName?: boolean;
  onSettle: () => void;
  onDelete: () => void;
}) {
  const isSettled = memory.status === "settled";
  const isLedgerOrBill =
    memory.category === "ledger" || memory.category === "bill";

  const catColor =
    memory.category === "birthday"
      ? colors.warning
      : memory.category === "ledger" || memory.category === "bill"
      ? colors.accent
      : colors.sky;

  const catBg =
    memory.category === "birthday"
      ? colors.warningBg
      : memory.category === "ledger" || memory.category === "bill"
      ? colors.accentSoft
      : colors.skySoft;

  return (
    <View style={[styles.memCard, isSettled && styles.memCardSettled]}>
      <View style={styles.memTopRow}>
        <View style={styles.memTagWrap}>
          <Text
            style={[
              styles.memCatTag,
              { color: catColor, backgroundColor: catBg },
            ]}
          >
            {memory.category}
          </Text>
          {!hideContactName && memory.contactName ? (
            <Text style={styles.memContactTag}>{memory.contactName}</Text>
          ) : null}
        </View>

        {typeof memory.amount === "number" && (
          <View style={styles.amountWrap}>
            <IndianRupee
              size={12}
              color={
                isSettled
                  ? colors.muted
                  : memory.direction === "payable"
                  ? colors.danger
                  : colors.sage
              }
            />
            <Text
              style={[
                styles.amountText,
                {
                  color: isSettled
                    ? colors.muted
                    : memory.direction === "payable"
                    ? colors.danger
                    : colors.sage,
                },
                isSettled && { textDecorationLine: "line-through" },
              ]}
            >
              {memory.amount}{" "}
              {memory.direction === "payable"
                ? "to pay"
                : memory.direction === "receivable"
                ? "to collect"
                : ""}
            </Text>
          </View>
        )}
      </View>

      <Text style={styles.memLabel}>{memory.label}</Text>
      <Text style={styles.memDetail}>{memory.detail}</Text>

      {memory.eventDate ? (
        <Text style={styles.memDate}>📅 {memory.eventDate}</Text>
      ) : null}

      <View style={styles.memActions}>
        {isLedgerOrBill && !isSettled && (
          <Pressable onPress={onSettle} style={styles.settleBtn}>
            <Check size={12} color={colors.sage} />
            <Text style={styles.settleBtnText}>Mark Settled</Text>
          </Pressable>
        )}
        {isSettled && <Text style={styles.settledLabel}>✓ Settled</Text>}
        <Pressable
          onPress={onDelete}
          style={styles.deleteMemBtn}
          hitSlop={6}
        >
          <Trash2 size={13} color={colors.danger} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: colors.overlay,
  },
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowOpacity: 0.24,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: -6 },
    elevation: 18,
  },
  dragHandleWrap: {
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: "rgba(255,255,255,0.22)",
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.lineSubtle,
    gap: 8,
  },
  headerSpacer: {
    width: 44,
    height: 44,
  },
  headerIconBadge: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: colors.skySoft,
    borderWidth: 1,
    borderColor: colors.skyBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: colors.text,
  },
  headerSub: {
    fontSize: 12,
    color: colors.muted,
    marginTop: 1,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  summaryRow: {
    flexDirection: "row",
    gap: 12,
    paddingTop: 16,
  },
  summaryBox: {
    flex: 1,
    minHeight: 82,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 8,
  },
  summaryDanger: {
    backgroundColor: colors.dangerBg,
    borderColor: "rgba(248, 113, 113, 0.16)",
  },
  summaryEmerald: {
    backgroundColor: colors.sageSoft,
    borderColor: "rgba(45, 212, 160, 0.16)",
  },
  summaryPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.985 }],
  },
  summaryTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  summaryLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  summaryValue: {
    fontSize: 21,
    fontWeight: "800",
    color: colors.text,
    letterSpacing: -0.3,
  },
  tabularAmount: {
    fontVariant: ["tabular-nums"],
  },
  peopleHint: {
    alignSelf: "flex-start",
    marginTop: 8,
    fontSize: 12,
    color: colors.muted,
  },
  searchBarRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 16,
  },
  searchInputWrap: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 0,
  },
  searchIconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  tabsSegment: {
    flexDirection: "row",
    backgroundColor: colors.sidebar,
    borderRadius: 16,
    padding: 4,
    marginTop: 16,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: colors.lineSubtle,
  },
  tabBtn: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 4,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  tabBtnActive: {
    backgroundColor: colors.surfaceElevated,
  },
  tabBtnText: {
    fontSize: 11.5,
    color: colors.muted,
    fontWeight: "600",
    textAlign: "center",
  },
  tabBtnTextActive: {
    color: "#FFFFFF",
    fontWeight: "700",
  },
  listScroll: {
    flexGrow: 1,
    paddingTop: 4,
    paddingBottom: 88,
    gap: 12,
  },
  contactCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSubtle,
  },
  contactCardPressed: {
    transform: [{ scale: 0.98 }],
    backgroundColor: colors.surfaceElevated,
  },
  avatarSmall: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarSmallText: {
    fontSize: 17,
    fontWeight: "800",
  },
  contactCardBody: {
    flex: 1,
    minWidth: 0,
  },
  contactCardName: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
  },
  contactCardSub: {
    fontSize: 12.5,
    color: colors.muted,
    marginTop: 4,
  },
  contactQuickActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  quickActionButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  quickActionPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.94 }],
  },
  balanceChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    marginTop: 6,
  },
  balanceChip: {
    overflow: "hidden",
    maxWidth: "100%",
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    fontSize: 10,
    fontWeight: "700",
  },
  balancePay: {
    color: colors.danger,
    backgroundColor: colors.dangerBg,
  },
  balanceCollect: {
    color: colors.sage,
    backgroundColor: colors.sageSoft,
  },
  tipCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: "auto",
    padding: 12,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineSubtle,
  },
  tipIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  tipText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  fab: {
    position: "absolute",
    right: 16,
    bottom: 16,
    width: 56,
    height: 56,
    borderRadius: 20,
    backgroundColor: colors.ctaBg,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.ctaBg,
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
  fabPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },
  emptyState: {
    flex: 1,
    minHeight: 300,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 24,
  },
  emptyIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  emptyStateMessage: {
    maxWidth: 300,
    color: colors.text,
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
  },
  emptyStateHint: {
    maxWidth: 280,
    marginTop: 8,
    color: colors.muted,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  emptyStateButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 24,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: colors.ctaBg,
  },
  emptyStateButtonText: {
    color: colors.ctaText,
    fontSize: 13,
    fontWeight: "700",
  },
  emptyCard: {
    padding: 20,
    borderRadius: 15,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    marginTop: 6,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.muted,
  },
  detailScroll: {
    paddingTop: 14,
    paddingBottom: 32,
    gap: 12,
  },
  profileCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    padding: 16,
    gap: 12,
  },
  profileTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  avatarCircle: {
    width: 52,
    height: 52,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: {
    fontSize: 21,
    fontWeight: "800",
  },
  profileInfo: {
    flex: 1,
  },
  profileName: {
    fontSize: 19,
    fontWeight: "700",
    color: colors.text,
  },
  profileRel: {
    fontSize: 12.5,
    color: colors.sky,
    fontWeight: "600",
    marginTop: 1,
  },
  profilePhone: {
    fontSize: 13.5,
    color: colors.muted,
    marginTop: 2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.sidebar,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 10,
  },
  metaText: {
    flex: 1,
    fontSize: 13,
    color: colors.textSecondary,
  },
  profileActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  profileActionBtn: {
    flex: 1,
    height: 40,
    borderRadius: 11,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  callBtnTint: {
    backgroundColor: colors.sageSoft,
    borderColor: colors.sageBorder,
  },
  waBtnTint: {
    backgroundColor: "rgba(37, 211, 102, 0.13)",
    borderColor: "rgba(37, 211, 102, 0.34)",
  },
  smsBtnTint: {
    backgroundColor: colors.skySoft,
    borderColor: colors.skyBorder,
  },
  phonebookBtn: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: colors.skySoft,
    borderWidth: 1,
    borderColor: colors.skyBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  importBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.skySoft,
    borderWidth: 1,
    borderColor: colors.skyBorder,
  },
  importBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.sky,
  },
  importedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: colors.sageSoft,
  },
  importedBadgeText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: colors.sage,
  },
  profileDeleteBtn: {
    width: 40,
    height: 40,
    borderRadius: 11,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  profileActionText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: colors.text,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
  },
  sectionHeaderTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.text,
  },
  smallAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: colors.ctaBg,
  },
  smallAddBtnText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.ctaText,
  },
  memCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 13,
    gap: 5,
  },
  memCardSettled: {
    opacity: 0.62,
  },
  memTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  memTagWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  memCatTag: {
    fontSize: 10.5,
    fontWeight: "700",
    textTransform: "capitalize",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  memContactTag: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textSecondary,
  },
  amountWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  amountText: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  memLabel: {
    fontSize: 14.5,
    fontWeight: "700",
    color: colors.text,
  },
  memDetail: {
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 18.5,
  },
  memDate: {
    fontSize: 12,
    color: colors.warning,
    marginTop: 2,
  },
  memActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
  },
  settleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.sageSoft,
    borderWidth: 1,
    borderColor: colors.sageBorder,
  },
  settleBtnText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: colors.sage,
  },
  settledLabel: {
    fontSize: 11.5,
    color: colors.sage,
    fontWeight: "700",
  },
  deleteMemBtn: {
    marginLeft: "auto",
    padding: 4,
  },
  formScroll: {
    paddingTop: 16,
    paddingBottom: 34,
    gap: 10,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: "600",
    color: colors.textSecondary,
    marginTop: 6,
  },
  input: {
    height: 46,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    paddingHorizontal: 13,
    color: colors.text,
    fontSize: 14,
  },
  textArea: {
    height: 92,
    paddingTop: 11,
    textAlignVertical: "top",
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  catChipActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  catChipEmerald: {
    backgroundColor: colors.sageSoft,
    borderColor: colors.sageBorder,
  },
  catChipDanger: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.dangerBorder,
  },
  catChipText: {
    fontSize: 12.5,
    color: colors.muted,
    fontWeight: "600",
  },
  catChipTextActive: {
    color: colors.accent,
    fontWeight: "700",
  },
  primaryBtn: {
    marginTop: 14,
    height: 48,
    borderRadius: 12,
    backgroundColor: colors.ctaBg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryBtnText: {
    fontSize: 14.5,
    fontWeight: "700",
    color: colors.ctaText,
  },
  backupCard: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    padding: 16,
    gap: 10,
  },
  backupTitle: {
    fontSize: 15.5,
    fontWeight: "700",
    color: colors.text,
  },
  backupSub: {
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.muted,
  },
  backupActionRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 2,
  },
  backupSecondaryBtn: {
    flex: 1,
    height: 42,
    borderRadius: 11,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  backupSecondaryText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.text,
  },
  backupPickBtn: {
    marginTop: 4,
    height: 46,
    borderRadius: 12,
    backgroundColor: colors.skySoft,
    borderWidth: 1,
    borderColor: colors.skyBorder,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  backupPickBtnText: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.sky,
  },
  restorePreviewCard: {
    marginTop: 4,
    padding: 12,
    borderRadius: 12,
    backgroundColor: colors.sidebar,
    borderWidth: 1,
    borderColor: colors.line,
    gap: 6,
  },
  restorePreviewTitle: {
    fontSize: 13.5,
    fontWeight: "700",
    color: colors.text,
  },
  restorePreviewMeta: {
    fontSize: 12.5,
    fontWeight: "600",
    color: colors.sage,
  },
  restorePreviewDate: {
    fontSize: 11.5,
    color: colors.muted,
  },
  restoreMergeBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: colors.sageSoft,
    borderWidth: 1,
    borderColor: colors.sageBorder,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  restoreMergeText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.sage,
  },
  restoreReplaceBtn: {
    flex: 1,
    height: 40,
    borderRadius: 10,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  restoreReplaceText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.danger,
  },
  backupFeedback: {
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  backupFeedbackSuccess: {
    backgroundColor: colors.sageSoft,
    borderColor: colors.sageBorder,
  },
  backupFeedbackError: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.dangerBorder,
  },
  backupFeedbackText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
