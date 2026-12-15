# Run with mix run --no-start test/membership_sandbox.exs
Application.ensure_all_started(:req)
Application.ensure_all_started(:phoenix)
ExUnit.start()

defmodule MembershipSandboxTest do
  use ExUnit.Case
  import Plug.Test
  alias KogasaFrontendWeb.{MembershipController, MembershipHTML, StripeHook}

  setup %{tmp_dir: dir} do
    old = System.get_env("KG_MEMBERSHIP_ALLOW_FILE")
    path = Path.join(dir, "allowed")
    File.write!(path, "127.0.0.1")
    System.put_env("KG_MEMBERSHIP_ALLOW_FILE", path)

    on_exit(fn ->
      if old,
        do: System.put_env("KG_MEMBERSHIP_ALLOW_FILE", old),
        else: System.delete_env("KG_MEMBERSHIP_ALLOW_FILE")
    end)
  end

  @moduletag :tmp_dir
  test "unlisted clients cannot enter membership actions or spoof the peer" do
    for action <- [:index, :checkout, :portal, :cancel, :admin] do
      c = conn(:get, "/donate") |> Plug.Conn.put_req_header("x-forwarded-for", "127.0.0.1")
      assert MembershipController.call(%{c | remote_ip: {127, 0, 0, 2}}, action).status == 403
    end

    System.delete_env("KG_MEMBERSHIP_ALLOW_FILE")
    assert MembershipController.call(conn(:get, "/donate"), :index).status == 403
  end

  test "both routes use the validated Steam session" do
    for path <- ["/subscribe", "/donate"] do
      %{plug: MembershipController} =
        Phoenix.Router.route_info(KogasaFrontendWeb.Router, "GET", path, "kogasa.tf")

      conn =
        conn(:get, path)
        |> init_test_session(%{"steamid" => "76561190000000005"})
        |> Plug.Conn.fetch_query_params()
        |> MembershipController.call(:index)

      assert conn.status == 302
      assert Plug.Conn.get_resp_header(conn, "location") == ["/stats/login.php?return=%2Fdonate"]
    end
  end

  test "missing or forged signature rejected" do
    c = conn(:post, "/donate/stripe", "{}")
    assert StripeHook.call(c, []).status == 400

    assert StripeHook.call(Plug.Conn.put_req_header(c, "stripe-signature", "bad"), []).status ==
             400
  end

  test "render isolated dashboard with CSRF protection" do
    id = "76561190000000006"
    {:ok, m} = KogasaFrontend.Billing.member(id, "view")

    page =
      MembershipHTML.index(%{steam: id, member: m, returned: false})
      |> Phoenix.HTML.Safe.to_iodata()
      |> IO.iodata_to_binary()

    assert page =~ "Loodie"

    for amount <- ["1,000", "2,000", "4,000"],
        do: assert(page =~ amount <> " Gems per paid month")

    assert page =~ "_csrf_token"
    assert page =~ "10,000 Gems"
    assert length(Regex.scan(~r/\/donate\/checkout/, page)) == 5
    refute page =~ "/donate/admin"
    assert page =~ "Stripe sandbox"
    assert page =~ "No real charges"

    active =
      Map.merge(m, %{
        "tier" => "loodie",
        "status" => "active",
        "portal" => true,
        "rewards" => [%{"gems" => 1000, "sent" => 0}]
      })

    dashboard =
      MembershipHTML.index(%{steam: id, member: active, returned: true})
      |> Phoenix.HTML.Safe.to_iodata()
      |> IO.iodata_to_binary()

    assert dashboard =~ "Sandbox only"
    assert dashboard =~ "/donate/cancel"
    refute dashboard =~ "Queued"
    assert length(Regex.scan(~r/\/donate\/checkout/, dashboard)) == 2
  end
end
