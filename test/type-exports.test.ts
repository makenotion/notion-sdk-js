import type {
  Client,
  CreateMeetingNoteParameters,
  CreateMeetingNoteResponse,
  CreatePageProperties,
  GetPageMarkdownParameters,
  GetPageMarkdownResponse,
  Heading4BlockObjectResponse,
  ListDataSourceTemplatesParameters,
  ListDataSourceTemplatesResponse,
  PlacePropertyItemObjectResponse,
  TabBlockObjectResponse,
  UpdatePageMarkdownParameters,
  UpdatePageMarkdownResponse,
  UpdatePageProperties,
} from "../src"

// These checks happen at compile time. Jest does not type-check, so a missing
// export fails `npm run build` instead of `npm test`.
describe("package root type exports", () => {
  it("names the inputs and results of public methods", () => {
    type Methods = {
      createMeetingNote: (
        args: CreateMeetingNoteParameters
      ) => Promise<CreateMeetingNoteResponse>
      retrieveMarkdown: (
        args: GetPageMarkdownParameters
      ) => Promise<GetPageMarkdownResponse>
      updateMarkdown: (
        args: UpdatePageMarkdownParameters
      ) => Promise<UpdatePageMarkdownResponse>
      listTemplates: (
        args: ListDataSourceTemplatesParameters
      ) => Promise<ListDataSourceTemplatesResponse>
    }
    const methods = (client: Client): Methods => ({
      createMeetingNote: client.blocks.meetingNotes.create,
      retrieveMarkdown: client.pages.retrieveMarkdown,
      updateMarkdown: client.pages.updateMarkdown,
      listTemplates: client.dataSources.listTemplates,
    })

    expect(methods).toBeInstanceOf(Function)
  })

  it("names the heading 4, tab, and place variants", () => {
    const heading: Heading4BlockObjectResponse["type"] = "heading_4"
    const tab: TabBlockObjectResponse["type"] = "tab"
    const place: PlacePropertyItemObjectResponse["type"] = "place"

    expect([heading, tab, place]).toEqual(["heading_4", "tab", "place"])
  })

  it("builds page properties without the surrounding request", () => {
    const created: CreatePageProperties = {}
    created["Status"] = { status: { name: "Done" } }

    const updated: UpdatePageProperties = {}
    updated["Queue"] = { select: { name: "Archived" } }
    // @ts-expect-error A select value needs a name or an ID.
    updated["Queue"] = { select: { label: "Archived" } }

    expect(Object.keys({ ...created, ...updated })).toEqual(["Status", "Queue"])
  })
})
