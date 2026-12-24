/**
 * Prepares the Xcode project for a release build on GitHub's Macs (.github/workflows/ios-testflight.yml), in the
 * checkout only: never commit what it changes. On a Mac with Xcode nothing here is needed.
 *
 *   node scripts/ios-release-project.mjs
 *
 * 1. Adds GoogleService-Info.plist to the App target's Copy Bundle Resources. The file is git-ignored, and a project
 *    that lists a missing file doesn't build, so it's listed only where the file was put in place first.
 * 2. Sets manual signing on the App target's Release configuration. Given to `xcodebuild` as arguments instead, these
 *    settings would reach every Swift package too, and "CapacitorApp does not support provisioning profiles" stops it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../ios/App/", import.meta.url));
const project = `${app}App.xcodeproj/project.pbxproj`;

const plist = "GoogleService-Info.plist";
const fileRef = "A5C0000000000000000000E2";
const buildFile = "A5C0000000000000000000E1";
// The App target's Release configuration, not the project's.
const releaseConfig = "504EC3181FED79650016851F /* Release */ = {";
const signing = {
  CODE_SIGN_STYLE: "Manual",
  CODE_SIGN_IDENTITY: '"Apple Distribution"',
  PROVISIONING_PROFILE_SPECIFIER: '"ASR CRM App Store"',
};

let text = readFileSync(project, "utf8");

/** Puts `lines` right after `anchor`, looking from `from` on. Stops when Xcode has changed the project's shape. */
function insertAfter(anchor, lines, from = "") {
  const start = text.indexOf(from);
  const at = start < 0 ? -1 : text.indexOf(anchor, start);
  if (at < 0) throw new Error(`"${anchor}" isn't in project.pbxproj${from && ` after "${from}"`}: update this script.`);
  const end = at + anchor.length;
  text = `${text.slice(0, end)}\n${lines}${text.slice(end)}`;
}

if (!existsSync(`${app}App/${plist}`)) throw new Error(`Put ${plist} in ios/App/App first.`);
if (text.includes(plist) || text.includes(signing.PROVISIONING_PROFILE_SPECIFIER)) throw new Error("project.pbxproj was already prepared.");

insertAfter("/* Begin PBXBuildFile section */", `\t\t${buildFile} /* ${plist} in Resources */ = {isa = PBXBuildFile; fileRef = ${fileRef} /* ${plist} */; };`);
insertAfter("/* Begin PBXFileReference section */", `\t\t${fileRef} /* ${plist} */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = "${plist}"; sourceTree = "<group>"; };`);
insertAfter("children = (", `\t\t\t\t${fileRef} /* ${plist} */,`, "504EC3061FED79650016851F /* App */ = {");
insertAfter("files = (", `\t\t\t\t${buildFile} /* ${plist} in Resources */,`, "504EC3021FED79650016851F /* Resources */ = {");

const start = text.indexOf(releaseConfig);
const end = text.indexOf("name = Release;", start);
if (start < 0 || end < 0) throw new Error("The App target's Release configuration isn't in project.pbxproj: update this script.");
const settings = text.slice(start, end).replace(/^\t*(?:CODE_SIGN_STYLE|CODE_SIGN_IDENTITY|PROVISIONING_PROFILE_SPECIFIER) = .*\n/gm, "");
text = text.slice(0, start) + settings + text.slice(end);
insertAfter("buildSettings = {", Object.entries(signing).map(([key, value]) => `\t\t\t\t${key} = ${value};`).join("\n"), releaseConfig);

writeFileSync(project, text);
console.log(`${plist} is in the App target's resources, and Release signs with ${signing.PROVISIONING_PROFILE_SPECIFIER}.`);
